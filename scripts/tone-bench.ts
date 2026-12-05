// Проверка судьи тонов на записях дикторов.
// node --experimental-strip-types scripts/tone-bench.ts <папка с одиночными слогами> [папка с парами]
// Имена файлов: Голос_слог_тон.wav (16 кГц, моно, 16 бит) и Голос_тонтон_номер.wav.
import fs from 'node:fs'
import path from 'node:path'
import { trackPitch, type PitchTrack } from '../src/lib/pitch.ts'
import { guessTone, judge, learnVoice, scaleOf, segment, shapeOf, surfaceTones, type VoiceProfile } from '../src/lib/tone.ts'

function readWav(file: string): Float32Array {
  const buffer = fs.readFileSync(file)
  let at = 12
  while (at < buffer.length - 8) {
    const id = buffer.toString('ascii', at, at + 4)
    const size = buffer.readUInt32LE(at + 4)
    if (id === 'data') {
      const count = Math.floor(Math.min(size, buffer.length - at - 8) / 2)
      const out = new Float32Array(count)
      for (let i = 0; i < count; i += 1) out[i] = buffer.readInt16LE(at + 8 + i * 2) / 32768
      return out
    }
    at += 8 + size + (size % 2)
  }
  throw new Error(`нет данных: ${file}`)
}

function withNoise(samples: Float32Array, level: number) {
  if (!level) return samples
  const out = new Float32Array(samples.length)
  let seed = 12345
  for (let i = 0; i < samples.length; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    out[i] = samples[i] + (seed / 0x7fffffff - 0.5) * 2 * level
  }
  return out
}

const [monoDir, pairDir] = process.argv.slice(2)
const noise = Number(process.env.NOISE || 0)
const verbose = process.env.VERBOSE === '1'

type Clip = { voice: string; key: string; tones: number[]; track: PitchTrack; file: string }

function load(dir: string, pair: boolean): Clip[] {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.wav'))
    .map((name) => {
      const [voice, key, last] = name.replace('.wav', '').split('_')
      const tones = pair ? [...key].map(Number) : [Number(last)]
      return { voice, key, tones, track: trackPitch(withNoise(readWav(path.join(dir, name)), noise)), file: name }
    })
}

function profiles(clips: Clip[]) {
  const byVoice = new Map<string, VoiceProfile | null>()
  for (const clip of clips) byVoice.set(clip.voice, learnVoice(byVoice.get(clip.voice) ?? null, clip.track))
  return byVoice
}

function report(title: string, rows: { want: number; got: number | null }[]) {
  const matrix = [1, 2, 3, 4].map(() => [0, 0, 0, 0, 0])
  let ok = 0
  for (const row of rows) {
    matrix[row.want - 1][row.got ? row.got - 1 : 4] += 1
    if (row.got === row.want) ok += 1
  }
  console.log(`\n${title}: ${ok}/${rows.length} = ${((ok / rows.length) * 100).toFixed(1)}%`)
  console.log('цель\\услышал   1    2    3    4   нет')
  matrix.forEach((line, index) => console.log(`     ${index + 1}      ${line.map((n) => String(n).padStart(4)).join(' ')}`))
}

if (monoDir) {
  const clips = load(monoDir, false)
  const known = profiles(clips)
  if (verbose) for (const [voice, profile] of known) console.log(voice, scaleOf(profile))
  for (const mode of ['с профилем голоса', 'без профиля'] as const) {
    const rows = clips.map((clip) => {
      const runs = segment(clip.track, 1)
      const scale = mode === 'с профилем голоса' ? scaleOf(known.get(clip.voice) ?? null) : null
      const shape = runs[0] ? shapeOf(clip.track, runs[0], scale) : null
      const guess = shape ? guessTone(shape, scale) : null
      if (verbose && mode === 'с профилем голоса' && guess && guess.tone !== clip.tones[0] && shape) {
        console.log(
          'ошибка',
          clip.file,
          '→',
          guess.tone,
          Object.values(guess.scores).map((n) => n.toFixed(2)).join(' '),
          `head ${shape.head.toFixed(1)} tail ${shape.tail.toFixed(1)} low@${shape.lowAt.toFixed(2)} range ${shape.range.toFixed(1)} rise ${shape.rise.toFixed(1)} fall ${shape.fall.toFixed(1)} mean ${shape.mean.toFixed(1)}`,
        )
      }
      return { want: clip.tones[0], got: guess?.tone ?? null }
    })
    report(`Одиночные слоги, ${mode}`, rows)
  }
}

if (pairDir) {
  const clips = load(pairDir, true)
  const known = profiles(clips)
  const rows: { want: number; got: number | null }[] = []
  let counted = 0
  let whole = 0
  for (const clip of clips) {
    const targets = surfaceTones(clip.tones)
    const verdict = judge(clip.track, targets, known.get(clip.voice) ?? null)
    if (verdict.problem) {
      if (verbose) console.log('нет оценки', clip.file, verdict.problem)
      for (const tone of targets) if (tone) rows.push({ want: tone, got: null })
      continue
    }
    counted += 1
    let all = true
    verdict.syllables.forEach((row) => {
      if (!row.target) return
      rows.push({ want: row.target, got: row.heard })
      if (row.heard !== row.target) {
        all = false
        if (verbose) console.log('ошибка', clip.file, `слог цель ${row.target} → ${row.heard}`, row.shape ? `${(row.shape.seconds * 1000).toFixed(0)}ms head ${row.shape.head.toFixed(1)} tail ${row.shape.tail.toFixed(1)} low@${row.shape.lowAt.toFixed(2)} rise ${row.shape.rise.toFixed(1)} fall ${row.shape.fall.toFixed(1)} creak ${row.shape.creak.toFixed(2)}` : '')
      }
    })
    if (all) whole += 1
  }
  report('Слоги в двусложных словах', rows)
  console.log(`слов разобрано ${counted}/${clips.length}, целиком верно ${whole}`)
}
