import { useEffect, useMemo, useRef, useState } from 'react'
import { speak, stopSpeech, unlockAudio } from '../lib/audio'
import { armMic, micSupported, record, takeUrl, type MicError, type Recording } from '../lib/mic'
import { syllables, toneOf } from '../lib/pinyin'
import { trackPitch } from '../lib/pitch'
import { judge, learnVoice, levelOf, scaleOf, surfaceTones, type Mark, type Verdict } from '../lib/tone'
import { useStore } from '../store'
import { Pinyin } from './Pinyin'

type Phase = 'idle' | 'arming' | 'rec' | 'think'

const PROBLEM: Record<string, string> = {
  silent: 'Не расслышал. Скажи громче и поближе к микрофону.',
  short: 'Вышло слишком коротко. Потяни гласный.',
  count: 'Слоги слились. Скажи чуть раздельнее.',
}

const MIC: Record<MicError, string> = {
  denied: 'Микрофон закрыт. Разреши доступ к нему в настройках браузера и попробуй ещё раз.',
  missing: 'На этом устройстве микрофон недоступен.',
  failed: 'Микрофон не запустился. Закрой другие приложения с записью и попробуй ещё раз.',
}

const COLUMN = 100
const TOP = 12
const BOTTOM = 88

const levelY = (level: number) => BOTTOM - ((Math.max(0.6, Math.min(5.4, level)) - 1) / 4) * (BOTTOM - TOP)

/** Образцовый контур тона по шкале 1–5: [доля слога, высота]. */
function ideal(tone: number, last: boolean): [number, number][] {
  if (tone === 1) return [[0, 4.8], [1, 4.8]]
  if (tone === 2) return [[0, 2.9], [0.35, 3.2], [1, 4.9]]
  if (tone === 3) return last ? [[0, 2.3], [0.3, 1.2], [0.6, 1.1], [1, 3.4]] : [[0, 2.4], [0.5, 1.4], [1, 1.1]]
  if (tone === 4) return [[0, 5], [0.3, 4.4], [1, 1.2]]
  return [[0.3, 2.6], [0.7, 2.4]]
}

function pathOf(points: [number, number][]) {
  return points.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
}

export function ToneCoach({
  hanzi,
  pinyin,
  ru,
  onResult,
}: {
  hanzi: string
  pinyin: string
  ru?: string
  onResult?: (verdict: Verdict) => void
}) {
  const store = useStore()
  const parts = useMemo(() => syllables(pinyin), [pinyin])
  const targets = useMemo(() => surfaceTones(parts.map((part) => toneOf(part))), [parts])
  const [phase, setPhase] = useState<Phase>('idle')
  const [level, setLevel] = useState(0)
  const [verdict, setVerdict] = useState<Verdict | null>(null)
  const [error, setError] = useState('')
  const [mine, setMine] = useState('')
  const live = useRef<Recording | null>(null)
  const alive = useRef(true)
  const scale = scaleOf(store.voice.profile)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      live.current?.stop()
    }
  }, [])

  useEffect(() => () => {
    if (mine) URL.revokeObjectURL(mine)
  }, [mine])

  function hearModel() {
    unlockAudio()
    void speak(hanzi, store.settings.voice, store.settings.speed === 'brisk' ? 'clear' : store.settings.speed, 'vocab')
  }

  async function toggle() {
    if (phase === 'rec') {
      live.current?.stop()
      return
    }
    if (phase !== 'idle') return
    // До любого ожидания: iPhone иначе оставляет микрофон в режиме «только слушать».
    armMic()
    stopSpeech()
    setError('')
    setPhase('arming')
    try {
      const recording = await record({
        onLevel: (value) => alive.current && setLevel(value),
        onStart: () => alive.current && setPhase('rec'),
      })
      live.current = recording
      const take = await recording.done
      live.current = null
      if (!alive.current) return
      setPhase('think')
      setLevel(0)
      if (!take.heard || take.samples.length < 1600) {
        setVerdict({ ok: false, score: 0, syllables: [], problem: 'silent' })
        setPhase('idle')
        return
      }
      const track = trackPitch(take.samples)
      const result = judge(track, targets, learnVoice(store.voice.profile, track))
      const written = parts.map((part) => toneOf(part) % 5)
      store.hearVoice(track, result, written.length === 2 ? written.join('') : undefined)
      if (!result.problem) store.bump()
      setMine(takeUrl(take.samples))
      setVerdict(result)
      setPhase('idle')
      onResult?.(result)
    } catch (reason) {
      if (!alive.current) return
      setError(MIC[(reason as MicError) in MIC ? (reason as MicError) : 'failed'])
      setPhase('idle')
    }
  }

  const all: number[] = []
  verdict?.syllables.forEach((row) => row.shape && all.push(...row.shape.points))
  const sorted = [...all].sort((a, b) => a - b)
  const middle = sorted.length ? sorted[sorted.length >> 1] : 0
  const toLevel = (semitone: number) => (scale?.sure ? levelOf(semitone, scale) : 3 + (semitone - middle) / 2.6)
  const heard = verdict && !verdict.problem
  const summary: Mark | null = !heard ? null : verdict.syllables.every((row) => row.mark === 'good' || row.mark === 'skip') ? 'good' : verdict.ok ? 'close' : 'miss'

  return (
    <div className="coach">
      <button type="button" className="coach-word" onClick={hearModel} aria-label={`Слушать: ${hanzi}`}>
        <b className="hanzi">{hanzi}</b>
        <Pinyin text={pinyin} className="pinyin-lg" />
        {ru && <small>{ru}</small>}
        <i className="coach-ear">
          <EarIcon /> образец
        </i>
      </button>

      <svg className="coach-chart" viewBox={`0 0 ${Math.max(1, targets.length) * COLUMN} 100`} role="img" aria-label="Контур тона: пунктир — образец, линия — твой голос">
        {[1, 2, 3, 4, 5].map((mark) => (
          <line key={mark} className="coach-grid" x1="0" x2={targets.length * COLUMN} y1={levelY(mark)} y2={levelY(mark)} />
        ))}
        {targets.map((tone, index) => {
          const from = index * COLUMN + 14
          const width = COLUMN - 28
          const row = verdict?.syllables[index]
          const model = ideal(tone, index === targets.length - 1).map(([x, y]) => [from + x * width, levelY(y)] as [number, number])
          const voice = row?.shape?.points.map((value, at) => [from + (at / 19) * width, levelY(toLevel(value))] as [number, number])
          return (
            <g key={index}>
              {index > 0 && <line className="coach-split" x1={index * COLUMN} x2={index * COLUMN} y1="6" y2="94" />}
              <path className={`coach-ideal tone-${tone || 5}`} d={pathOf(model)} />
              {voice && <path className="coach-voice" data-mark={row?.mark} d={pathOf(voice)} />}
            </g>
          )
        })}
      </svg>

      <div className="coach-syllables">
        {parts.map((part, index) => {
          const row = verdict?.syllables[index]
          return (
            <span key={index} data-mark={heard ? row?.mark : undefined}>
              <Pinyin text={part} />
              {heard && row && row.mark !== 'skip' && (
                <small>{row.mark === 'good' ? 'чисто' : row.mark === 'close' ? 'почти' : row.heard && row.heard !== row.target ? `слышен ${row.heard}-й` : 'нечётко'}</small>
              )}
              {heard && row?.mark === 'skip' && <small>лёгкий</small>}
              {!heard && targets[index] !== toneOf(part) % 5 && <small>звучит как {targets[index]}-й</small>}
            </span>
          )
        })}
      </div>

      <div className="coach-verdict" data-mark={summary ?? undefined} aria-live="polite">
        {error ? (
          <p>{error}</p>
        ) : verdict?.problem ? (
          <p>{PROBLEM[verdict.problem]}</p>
        ) : heard ? (
          <>
            <b>{summary === 'good' ? 'Хорошо' : summary === 'close' ? 'Почти' : 'Мимо'}</b>
            <p>{verdict.syllables.find((row) => row.tip)?.tip || 'Тон попал в контур. Повтори ещё раз, чтобы закрепить.'}</p>
          </>
        ) : (
          <p>{!micSupported() ? MIC.missing : phase === 'rec' ? 'Говори. Запись остановится сама.' : 'Послушай образец, нажми на микрофон и повтори.'}</p>
        )}
      </div>

      <div className="coach-actions">
        <button
          type="button"
          className="mic"
          data-phase={phase}
          style={{ ['--level' as string]: level }}
          onClick={() => void toggle()}
          disabled={phase === 'arming' || phase === 'think' || !micSupported()}
          aria-label={phase === 'rec' ? 'Остановить запись' : 'Записать голос'}
        >
          <MicIcon />
          <span>{phase === 'rec' ? 'Говори' : phase === 'arming' ? 'Секунду' : phase === 'think' ? 'Слушаю' : verdict ? 'Ещё раз' : 'Сказать'}</span>
        </button>
        {mine && (
          <button
            type="button"
            className="ghost coach-self"
            onClick={() => {
              stopSpeech()
              void new Audio(mine).play().catch(() => undefined)
            }}
          >
            Себя
          </button>
        )}
      </div>
    </div>
  )
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function EarIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z" fill="currentColor" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}
