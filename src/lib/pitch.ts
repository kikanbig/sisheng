// Основной тон голоса (F0) по записи: YIN на 16 кГц плюс выбор самой плавной
// линии среди кандидатов. Здесь нет ничего браузерного — тот же код проверяется
// на записях дикторов из Node.

export const PITCH_RATE = 16000
const HOP = 80 // 5 мс
const WINDOW = 400 // 25 мс
const F_MIN = 62
const F_MAX = 560
const TAU_MIN = Math.floor(PITCH_RATE / F_MAX)
const TAU_MAX = Math.ceil(PITCH_RATE / F_MIN)
const KEEP = 4
const MIN_WIDTH = 96
const VOICED_DIP = 0.5
const LOW_BOX = 10

export type PitchTrack = {
  /** шаг между кадрами, секунды */
  step: number
  /** частота в герцах, 0 — голоса нет */
  f0: Float32Array
  /** громкость кадра */
  rms: Float32Array
}

export function resample(input: Float32Array, from: number, to = PITCH_RATE): Float32Array {
  if (from === to) return input
  const ratio = from / to
  const length = Math.floor(input.length / ratio)
  const out = new Float32Array(length)
  // Усреднение по окну перед прореживанием гасит высокие частоты, которые иначе
  // отразились бы в диапазон голоса.
  const span = Math.max(1, Math.round(ratio))
  for (let i = 0; i < length; i += 1) {
    const at = Math.floor(i * ratio)
    let sum = 0
    let n = 0
    for (let j = at; j < at + span && j < input.length; j += 1) {
      sum += input[j]
      n += 1
    }
    out[i] = n ? sum / n : 0
  }
  return out
}

export const toSemitone = (hz: number) => 12 * Math.log2(hz / 100)
export const fromSemitone = (st: number) => 100 * 2 ** (st / 12)

type Candidate = { st: number; dip: number }

/**
 * Кандидаты периода для одного кадра. Сравниваются два соседних отрезка длиной
 * около полутора периодов по обе стороны от центра кадра: короткое окно держит
 * быстрые падения и подъёмы тона, на которых длинное окно «размазывает» период.
 */
function candidates(x: Float32Array, energy: Float64Array, center: number, diff: Float32Array): Candidate[] {
  for (let tau = TAU_MIN - 1; tau <= TAU_MAX + 1; tau += 1) {
    const width = Math.max(MIN_WIDTH, Math.round(tau * 1.5))
    const from = center - ((width + tau) >> 1)
    if (from < 0 || from + width + tau >= x.length) {
      diff[tau] = 1
      continue
    }
    let cross = 0
    for (let j = from; j < from + width; j += 1) cross += x[j] * x[j + tau]
    const power = energy[from + width] - energy[from] + energy[from + width + tau] - energy[from + tau]
    diff[tau] = power > 1e-9 ? Math.max(0, 1 - (2 * cross) / power) : 1
  }
  const found: Candidate[] = []
  for (let tau = TAU_MIN; tau <= TAU_MAX; tau += 1) {
    const here = diff[tau]
    if (here > 0.55 || here > diff[tau - 1] || here >= diff[tau + 1]) continue
    const a = diff[tau - 1]
    const c = diff[tau + 1]
    const denom = a - 2 * here + c
    const shift = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0
    // Кратные периоды дают такие же провалы, поэтому длинный период получает небольшой штраф.
    found.push({ st: toSemitone(PITCH_RATE / (tau + shift)), dip: here + 0.035 * Math.log2(tau / TAU_MIN) })
  }
  found.sort((p, q) => p.dip - q.dip)
  return found.slice(0, KEEP)
}

/** Дорожка тона по записи с частотой 16 кГц. */
export function trackPitch(samples: Float32Array): PitchTrack {
  const frames = Math.max(0, Math.floor((samples.length - WINDOW) / HOP) + 1)
  const f0 = new Float32Array(frames)
  const rms = new Float32Array(frames)
  const diff = new Float32Array(TAU_MAX + 3)
  const energy = new Float64Array(samples.length + 1)
  for (let i = 0; i < samples.length; i += 1) energy[i + 1] = energy[i] + samples[i] * samples[i]

  // Громкость считаем по низам (до ~1,5 кГц): там живёт голос, а шипящие почти не слышны.
  const low = new Float64Array(samples.length + 1)
  let box = 0
  for (let i = 0; i < samples.length; i += 1) {
    box += samples[i]
    if (i >= LOW_BOX) box -= samples[i - LOW_BOX]
    const value = box / LOW_BOX
    low[i + 1] = low[i] + value * value
  }
  let peak = 0
  for (let i = 0; i < frames; i += 1) {
    const at = i * HOP
    rms[i] = Math.sqrt((low[at + WINDOW] - low[at]) / WINDOW)
    if (rms[i] > peak) peak = rms[i]
  }
  const floor = Math.max(0.002, peak * 0.06)
  const options: Candidate[][] = []
  for (let i = 0; i < frames; i += 1) {
    options.push(rms[i] < floor ? [] : candidates(samples, energy, i * HOP + (WINDOW >> 1), diff))
  }

  // По каждому звучащему куску выбираем цепочку кандидатов с наименьшими скачками.
  let start = -1
  for (let i = 0; i <= frames; i += 1) {
    const on = i < frames && options[i].length > 0
    if (on && start < 0) start = i
    if (on || start < 0) continue
    smoothPath(options, start, i, f0)
    start = -1
  }
  dropSpecks(f0, rms, peak)
  fillGaps(f0, rms)
  return { step: HOP / PITCH_RATE, f0, rms }
}

/**
 * Низкие и скрипучие голоса дают неровные периоды, и дорожка рвётся посреди
 * гласного. Если голос по громкости не прерывался, короткий разрыв достраиваем.
 */
function fillGaps(f0: Float32Array, rms: Float32Array) {
  const longest = Math.round((0.1 * PITCH_RATE) / HOP)
  let last = -1
  for (let i = 0; i < f0.length; i += 1) {
    if (f0[i] <= 0) continue
    const gap = i - last - 1
    if (last >= 0 && gap > 0 && gap <= longest) {
      const level = Math.min(rms[last], rms[i])
      let quietest = Infinity
      for (let j = last + 1; j < i; j += 1) quietest = Math.min(quietest, rms[j])
      const a = toSemitone(f0[last])
      const b = toSemitone(f0[i])
      if (quietest >= level * 0.6 && Math.abs(a - b) < 9) {
        for (let j = last + 1; j < i; j += 1) f0[j] = fromSemitone(a + ((b - a) * (j - last)) / (gap + 1))
      }
    }
    last = i
  }
}

function smoothPath(options: Candidate[][], from: number, to: number, f0: Float32Array) {
  const cost: number[][] = []
  const back: number[][] = []
  for (let i = from; i < to; i += 1) {
    const row = options[i]
    const here: number[] = []
    const link: number[] = []
    for (let k = 0; k < row.length; k += 1) {
      let best = 0
      let bestCost = 0
      if (i > from) {
        bestCost = Infinity
        const prev = options[i - 1]
        for (let j = 0; j < prev.length; j += 1) {
          const jump = Math.abs(row[k].st - prev[j].st)
          const total = cost[i - from - 1][j] + jump * 0.16
          if (total < bestCost) {
            bestCost = total
            best = j
          }
        }
      }
      here.push(bestCost + row[k].dip * 1.4)
      link.push(best)
    }
    cost.push(here)
    back.push(link)
  }
  let pick = 0
  const last = cost[cost.length - 1]
  for (let k = 1; k < last.length; k += 1) if (last[k] < last[pick]) pick = k
  for (let i = to - 1; i >= from; i -= 1) {
    const chosen = options[i][pick]
    f0[i] = chosen.dip < VOICED_DIP ? fromSemitone(chosen.st) : 0
    pick = back[i - from][pick]
  }
}

/** Короткие вспышки «голоса» посреди тишины — щелчки, придыхание, свист. */
function dropSpecks(f0: Float32Array, rms: Float32Array, peak: number) {
  const strong: number[] = []
  for (let i = 0; i < f0.length; i += 1) if (f0[i] > 0 && rms[i] >= peak * 0.4) strong.push(toSemitone(f0[i]))
  strong.sort((p, q) => p - q)
  const centre = strong.length ? strong[strong.length >> 1] : NaN
  const shortest = Math.round((0.03 * PITCH_RATE) / HOP)
  let start = -1
  for (let i = 0; i <= f0.length; i += 1) {
    const on = i < f0.length && f0[i] > 0
    if (on && start < 0) start = i
    if (!on && start >= 0) {
      let loud = 0
      const values: number[] = []
      for (let j = start; j < i; j += 1) {
        loud = Math.max(loud, rms[j])
        values.push(toSemitone(f0[j]))
      }
      values.sort((p, q) => p - q)
      const stray = !Number.isNaN(centre) && loud < peak * 0.3 && Math.abs(values[values.length >> 1] - centre) > 9
      if (i - start < shortest || loud < peak * 0.12 || stray) for (let j = start; j < i; j += 1) f0[j] = 0
      start = -1
    }
  }
}
