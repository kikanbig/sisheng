// Судья тонов: режет дорожку голоса на слоги и решает, какой тон получился.
// Чистые функции без браузера — их же гоняет проверка на записях дикторов.
import { toSemitone, type PitchTrack } from './pitch.ts'

export type ToneId = 1 | 2 | 3 | 4

const BIN = 0.5
const BIN_FROM = -14
const BINS = 100

/**
 * Голос ученика: как часто встречается каждая высота (шаг — полтона от 100 Гц).
 * Из этого получается «дно» и «верх» голоса, к которым привязана шкала тонов 1–5.
 */
export type VoiceProfile = { bins: number[]; n: number }

export type Scale = { lo: number; hi: number; sure: boolean }

export type Shape = {
  /** кадры начала и конца слога в дорожке */
  from: number
  to: number
  /** 20 точек контура, полутона */
  points: number[]
  head: number
  tail: number
  low: number
  high: number
  /** где минимум и максимум, 0…1 */
  lowAt: number
  highAt: number
  range: number
  /** подъём после минимума и падение до него */
  rise: number
  fall: number
  mean: number
  /** размах во второй половине слога: въезд в ноту в начале сюда не попадает */
  settle: number
  /** доля слога, где голос «скрипел» на самом дне */
  creak: number
  /** длительность звучания, секунды */
  seconds: number
}

const POINTS = 20
const clamp = (value: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, value))
const mean = (list: number[]) => (list.length ? list.reduce((sum, item) => sum + item, 0) / list.length : 0)

type Run = { from: number; to: number }

/** Звучащие куски: голос слышен или гласный идёт со «скрипом», который дорожка не ловит. */
function islands(track: PitchTrack): Run[] {
  let peak = 0
  for (let i = 0; i < track.rms.length; i += 1) peak = Math.max(peak, track.rms[i])
  const bridge = Math.round(0.025 / track.step)
  const shortest = Math.round(0.04 / track.step)
  const runs: Run[] = []
  let start = -1
  let gap = 0
  for (let i = 0; i < track.f0.length; i += 1) {
    if (track.f0[i] > 0 || track.rms[i] >= peak * 0.32) {
      if (start < 0) start = i
      gap = 0
      continue
    }
    if (start < 0) continue
    gap += 1
    if (gap > bridge) {
      runs.push({ from: start, to: i - gap + 1 })
      start = -1
      gap = 0
    }
  }
  if (start >= 0) runs.push({ from: start, to: track.f0.length - gap })
  return runs.filter((run) => {
    if (run.to - run.from < shortest) return false
    for (let i = run.from; i < run.to; i += 1) if (track.f0[i] > 0) return true
    return false
  })
}

/** Самая глубокая «долина» громкости или излом тона внутри звучащего куска. */
function splitPoint(track: PitchTrack, run: Run): number {
  const size = run.to - run.from
  const lo = run.from + Math.round(size * 0.22)
  const hi = run.from + Math.round(size * 0.78)
  const reach = Math.max(2, Math.round(0.02 / track.step))
  let best = run.from + (size >> 1)
  let bestScore = -Infinity
  for (let i = lo; i <= hi; i += 1) {
    const here = (track.rms[i - 1] + track.rms[i] + track.rms[i + 1]) / 3
    // Долина меряется по ближайшим «холмам» слева и справа, а не по общему пику.
    let left = 0
    let right = 0
    for (let j = run.from; j < i; j += 1) left = Math.max(left, track.rms[j])
    for (let j = i + 1; j < run.to; j += 1) right = Math.max(right, track.rms[j])
    const valley = 1 - here / (Math.min(left, right) || 1)
    const a = track.f0[i - reach] > 0 ? toSemitone(track.f0[i - reach]) : NaN
    const b = track.f0[i + reach] > 0 ? toSemitone(track.f0[i + reach]) : NaN
    const jump = Number.isFinite(a) && Number.isFinite(b) ? Math.min(1, Math.abs(a - b) / 6) : 0
    const centre = 1 - Math.abs(i - (run.from + size / 2)) / (size / 2)
    const score = valley * 1.5 + jump * 0.5 + centre * 0.3
    if (score > bestScore) {
      bestScore = score
      best = i
    }
  }
  return best
}

/** Делит запись на нужное число слогов. */
export function segment(track: PitchTrack, count: number, light: boolean[] = []): Run[] {
  const runs = islands(track)
  if (!runs.length) return []
  const tiny = Math.round(0.06 / track.step)
  while (runs.length > count) {
    let shortest = 0
    for (let i = 1; i < runs.length; i += 1) {
      if (runs[i].to - runs[i].from < runs[shortest].to - runs[shortest].from) shortest = i
    }
    if (runs[shortest].to - runs[shortest].from < tiny) {
      runs.splice(shortest, 1)
      continue
    }
    let closest = 0
    for (let i = 1; i < runs.length - 1; i += 1) {
      if (runs[i + 1].from - runs[i].to < runs[closest + 1].from - runs[closest].to) closest = i
    }
    runs.splice(closest, 2, { from: runs[closest].from, to: runs[closest + 1].to })
  }
  while (runs.length < count) {
    let longest = 0
    for (let i = 1; i < runs.length; i += 1) {
      if (runs[i].to - runs[i].from > runs[longest].to - runs[longest].from) longest = i
    }
    const run = runs[longest]
    if (run.to - run.from < Math.round(0.14 / track.step)) break
    const at = splitPoint(track, run)
    runs.splice(longest, 1, { from: run.from, to: at }, { from: at + 1, to: run.to })
  }
  // Обрывок рядом с очень длинным куском значит, что два слога слиплись,
  // а «слогом» посчитался осколок. Лёгкий слог коротким быть вправе.
  if (runs.length === count && count >= 2) {
    let longest = 0
    let shortest = 0
    for (let i = 1; i < runs.length; i += 1) {
      if (runs[i].to - runs[i].from > runs[longest].to - runs[longest].from) longest = i
      if (runs[i].to - runs[i].from < runs[shortest].to - runs[shortest].from) shortest = i
    }
    const long = runs[longest].to - runs[longest].from
    const short = runs[shortest].to - runs[shortest].from
    if (!light[shortest] && short < long * 0.3 && long * track.step >= 0.36) {
      const run = runs[longest]
      const at = splitPoint(track, run)
      const next = runs.filter((_, index) => index !== shortest && index !== longest)
      next.push({ from: run.from, to: at }, { from: at + 1, to: run.to })
      next.sort((a, b) => a.from - b.from)
      return next
    }
  }
  return runs
}

/** Контур слога: полутона, без краёв, где согласный искажает тон. */
export function shapeOf(track: PitchTrack, run: Run, scale: Scale | null = null): Shape | null {
  let first = -1
  let last = -1
  const voiced: number[] = []
  for (let i = run.from; i < run.to; i += 1) {
    if (track.f0[i] <= 0) continue
    if (first < 0) first = i
    last = i
    voiced.push(toSemitone(track.f0[i]))
  }
  if (voiced.length * track.step < 0.03) return null
  const sorted = [...voiced].sort((a, b) => a - b)
  const centre = sorted[sorted.length >> 1]
  // Дно для «скрипа»: ниже него голос уже не поёт, а трещит, и высота там условна.
  const bottom = scale?.sure ? scale.lo - 1 : Math.max(sorted[0], centre - 7) - 1
  const raw: number[] = []
  let creaky = 0
  for (let i = first; i < run.to; i += 1) {
    if (track.f0[i] > 0) {
      const value = toSemitone(track.f0[i])
      // Скачок на октаву вниз — удвоение периода на скрипе, а не настоящая нота.
      if (value < centre - 8.5 || (scale?.sure && value < scale.lo - 3.5)) {
        raw.push(bottom)
        creaky += 1
      } else raw.push(value)
    } else if (i > last) {
      // Громкий хвост без чистого тона: голос ушёл в скрип на самом низу.
      raw.push(bottom)
      creaky += 1
    } else {
      raw.push(raw.length ? raw[raw.length - 1] : bottom)
    }
  }
  // Короткий громкий хвост — это ещё не скрип, а затухание; длинный оставляем.
  const tailCreak = run.to - 1 - last
  if (tailCreak * track.step < 0.045) {
    raw.length -= tailCreak
    creaky -= tailCreak
  }
  if (raw.length < 5) return null
  const cutHead = Math.max(1, Math.round(raw.length * 0.12))
  const cutTail = Math.max(1, Math.round(raw.length * 0.06))
  const body = raw.slice(cutHead, raw.length - cutTail)
  if (body.length < 4) return null
  const smooth = body.map((_, i) => {
    const window = body.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b)
    return window[window.length >> 1]
  })
  const points: number[] = []
  for (let i = 0; i < POINTS; i += 1) {
    const at = (i / (POINTS - 1)) * (smooth.length - 1)
    const left = Math.floor(at)
    const right = Math.min(smooth.length - 1, left + 1)
    points.push(smooth[left] + (smooth[right] - smooth[left]) * (at - left))
  }
  const head = mean(points.slice(0, 4))
  const tail = mean(points.slice(-4))
  let lowAt = 0
  let highAt = 0
  for (let i = 1; i < POINTS; i += 1) {
    if (points[i] < points[lowAt]) lowAt = i
    if (points[i] > points[highAt]) highAt = i
  }
  const low = points[lowAt]
  const high = points[highAt]
  const before = Math.max(...points.slice(0, lowAt + 1))
  const after = Math.max(...points.slice(lowAt))
  return {
    from: first,
    to: first + raw.length,
    points,
    head,
    tail,
    low,
    high,
    lowAt: lowAt / (POINTS - 1),
    highAt: highAt / (POINTS - 1),
    range: high - low,
    rise: after - low,
    fall: before - low,
    mean: mean(points),
    settle: Math.max(...points.slice(8)) - Math.min(...points.slice(8)),
    creak: Math.max(0, creaky) / raw.length,
    seconds: raw.length * track.step,
  }
}

/** Дно и верх голоса по накопленным попыткам. */
export function scaleOf(profile: VoiceProfile | null): Scale | null {
  if (!profile) return null
  const total = profile.bins.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return null
  const at = (share: number) => {
    let seen = 0
    for (let i = 0; i < BINS; i += 1) {
      seen += profile.bins[i] ?? 0
      if (seen >= total * share) return BIN_FROM + (i + 0.5) * BIN
    }
    return BIN_FROM + BINS * BIN
  }
  const hi = at(0.95)
  let lo = at(0.06)
  const width = hi - lo
  // Узкий разброс значит, что слышали мало разных тонов: высоте пока верить нельзя.
  const sure = profile.n >= 3 && width >= 5.5
  if (width > 15) lo = hi - 15
  if (width < 8) lo = hi - 8
  return { lo, hi, sure }
}

/** Высота по пятибалльной шкале тонов: 1 — дно голоса, 5 — верх. */
export function levelOf(semitone: number, scale: Scale) {
  return 1 + (4 * (semitone - scale.lo)) / (scale.hi - scale.lo)
}

export type ToneGuess = { tone: ToneId; scores: Record<ToneId, number>; margin: number }

/**
 * Какой тон слышен в контуре. Без шкалы голоса судим только по форме:
 * ровно, вверх, вниз, с ямой. Со шкалой добавляется высота, без неё первый
 * тон не отличить от низкого третьего.
 */
export function guessTone(shape: Shape, scale: Scale | null, last = true): ToneGuess {
  const known = scale !== null && scale.sure
  const move = shape.tail - shape.head
  const level = known ? levelOf(shape.mean, scale) : NaN
  const headLevel = known ? levelOf(shape.head, scale) : NaN
  const tailLevel = known ? levelOf(shape.tail, scale) : NaN

  const flat = clamp(1 - Math.max(0, Math.min(shape.range, shape.settle + 0.6) - 1.4) / 3)
  const high = known ? clamp((level - 3.0) / 1.0) : 0.7
  const t1 = flat * (known ? 0.2 + 0.8 * high : 0.7) * (1 - shape.creak)

  const climb = Math.max(move, shape.rise - shape.fall * 0.7)
  const lateLow = shape.lowAt > 0.6 ? 0.6 : 1
  const endsHigh = known ? 0.5 + 0.5 * clamp((tailLevel - 2.8) / 1.0) : 1
  // Подъём начинается из середины голоса; первый тон с «въездом» стартует уже наверху.
  const startsMid = known ? 0.4 + 0.6 * clamp(1 - Math.max(0, headLevel - 3.5) / 0.8) : 1
  // В середине слова подъём короче: хватает и небольшого, лишь бы голос шёл вверх.
  const gentle = last ? 0 : 0.42 * clamp((shape.rise - shape.fall) / 1.5)
  // Второй тон почти не опускается перед подъёмом (у дикторов не больше 0,7 полутона).
  // Заметная яма в середине слога — это третий тон, как бы высоко голос потом ни ушёл.
  const dipsFirst = shape.lowAt > 0.15 && shape.lowAt < 0.9 ? clamp(1 - (shape.fall - 1.2) / 2.2) : 1
  const t2 = Math.max(clamp((climb - 1) / 4), gentle) * lateLow * endsHigh * startsMid * dipsFirst

  const drop = Math.max(-move, shape.fall - shape.rise * 0.7)
  const lateHigh = shape.highAt > 0.45 ? 0.6 : 1
  const startsHigh = known ? 0.25 + 0.75 * clamp((headLevel - 2.7) / 0.8) : 1
  const t4 = clamp((drop - 1.3) / (last ? 5 : 4)) * lateHigh * startsHigh

  const dip = shape.lowAt > 0.15 && shape.lowAt < 0.9 ? clamp(Math.min(shape.fall, shape.rise) / 2.5) : 0
  const lowness = known ? clamp((3.3 - level) / 1.0) : 0.5
  const startsLow = known ? clamp(1 - Math.max(0, headLevel - 2.6) / 0.8) : 0
  const lowFall = lowness * startsLow * clamp(1 - Math.max(0, move) / (last ? 3 : 1.5))
  // Яма с заметным падением узнаётся и без шкалы голоса, и при шкале, собранной на одних третьих тонах.
  // Четвёртый тон с хвостом вверх начинается с самого верха голоса, третий — нет.
  const notTop = known ? clamp((4.2 - headLevel) / 0.8) : 1
  const deep = clamp((shape.fall - 2) / 2) * clamp((shape.rise - 2) / 2) * notTop
  const dipped = dip * (known ? Math.max(0.4 + 0.6 * lowness, 0.75 * deep) : 0.75)
  const creaked = clamp(shape.creak / 0.3) * (known ? 0.5 + 0.5 * startsLow : 0.6)
  // В середине слова третий тон — просто низкий; полная «яма» бывает только на конце.
  const t3 = Math.max(dipped, lowFall * (last ? 0.9 : 1), creaked)

  const scores = { 1: t1, 2: t2, 3: t3, 4: t4 } as Record<ToneId, number>
  const order = ([1, 2, 3, 4] as ToneId[]).sort((a, b) => scores[b] - scores[a])
  return { tone: order[0], scores, margin: scores[order[0]] - scores[order[1]] }
}

export type Mark = 'good' | 'close' | 'miss' | 'skip'

export type SyllableVerdict = {
  target: number
  heard: ToneId | null
  mark: Mark
  tip: string
  shape: Shape | null
}

export type Verdict = {
  ok: boolean
  /** 0…100 */
  score: number
  syllables: SyllableVerdict[]
  /** почему оценки нет: тихо, коротко, не то число слогов */
  problem: '' | 'silent' | 'short' | 'count'
}

const TIPS: Record<number, Record<number, string>> = {
  1: {
    2: 'Голос пополз вверх. Первый тон держи ровно, как тянешь одну ноту.',
    3: 'Вышло низко. Первый тон — самый высокий: возьми ноту выше и тяни.',
    4: 'Голос упал в конце. Не отпускай ноту — ровно и высоко до конца.',
  },
  2: {
    1: 'Вышло ровно. Начни ниже и веди голос вверх, как в вопросе «Да?»',
    3: 'Голос застрял внизу. Поднимайся сразу и заканчивай высоко.',
    4: 'Голос пошёл вниз, а нужен подъём — как в удивлённом «Что?»',
  },
  3: {
    1: 'Слишком высоко и ровно. Третий тон живёт внизу: опусти голос.',
    2: 'Получился подъём без низа. Сначала уйди вниз и задержись там.',
    4: 'Падение началось сверху. Третий тон низкий с самого начала.',
  },
  4: {
    1: 'Вышло ровно. Бросай голос сверху вниз, коротко, как «Нет!»',
    2: 'Голос пошёл вверх. Четвёртый тон падает — начни высоко и урони.',
    3: 'Падение вялое и низкое. Начни заметно выше и падай резко.',
  },
}

/** Поверхностные тоны: 3+3 читается как 2+3, лёгкий слог помечен нулём. */
export function surfaceTones(tones: number[]): number[] {
  const out = tones.map((tone) => (tone === 5 ? 0 : tone))
  for (let i = out.length - 2; i >= 0; i -= 1) {
    if (out[i] === 3 && tones[i + 1] === 3) out[i] = 2
  }
  return out
}

export function judge(track: PitchTrack, targets: number[], profile: VoiceProfile | null): Verdict {
  const scale = scaleOf(profile)
  const empty = (problem: Verdict['problem']): Verdict => ({ ok: false, score: 0, syllables: [], problem })
  const voiced = track.f0.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0)
  if (voiced * track.step < 0.05) return empty('silent')
  if (voiced * track.step < 0.09 * targets.length) return empty('short')
  const runs = segment(track, targets.length, targets.map((tone) => tone === 0))
  if (runs.length !== targets.length) return empty('count')

  const syllables: SyllableVerdict[] = runs.map((run, index) => {
    const target = targets[index]
    const shape = shapeOf(track, run, scale)
    if (target === 0) return { target, heard: null, mark: 'skip', tip: '', shape }
    if (!shape) return { target, heard: null, mark: 'miss', tip: 'Слог вышел слишком коротким — потяни гласный.', shape }
    const guess = guessTone(shape, scale, index === targets.length - 1)
    const want = target as ToneId
    const own = guess.scores[want]
    if (guess.tone === want) {
      const sure = own >= 0.5 && guess.margin >= 0.12
      return { target, heard: guess.tone, mark: sure ? 'good' : 'close', tip: sure ? '' : softTip(want), shape }
    }
    const near = own >= 0.42 && guess.scores[guess.tone] - own < 0.12
    // В беглой речи тон перед соседом сжимается: четвёртый падает лишь до середины, второй едва
    // поднимается. Носители так и говорят, поэтому «ровно с нужным уклоном» — почти, а не мимо.
    const inside = index < targets.length - 1 && guess.tone === 1
    const slope = shape.fall - shape.rise
    const squeezed = inside && ((want === 4 && slope >= 0.8) || (want === 2 && slope <= -0.8))
    if (squeezed) return { target, heard: guess.tone, mark: 'close', tip: softTip(want), shape }
    return {
      target,
      heard: guess.tone,
      mark: near ? 'close' : 'miss',
      tip: TIPS[want]?.[guess.tone] ?? '',
      shape,
    }
  })

  const judged = syllables.filter((row) => row.mark !== 'skip')
  const points = judged.reduce((sum, row) => sum + (row.mark === 'good' ? 1 : row.mark === 'close' ? 0.6 : 0), 0)
  const score = judged.length ? Math.round((points / judged.length) * 100) : 0
  return { ok: judged.every((row) => row.mark !== 'miss'), score, syllables, problem: '' }
}

function softTip(tone: ToneId) {
  return {
    1: 'Тон узнаётся. Ещё ровнее и чуть выше — будет чисто.',
    2: 'Тон узнаётся. Подъём сделай смелее, до самого верха.',
    3: 'Тон узнаётся. Уйди ниже и не торопись выходить.',
    4: 'Тон узнаётся. Падай резче: высоко начал — быстро вниз.',
  }[tone]
}

/** Обновляет профиль голоса по новой записи: диапазон складывается из многих попыток. */
export function learnVoice(profile: VoiceProfile | null, track: PitchTrack): VoiceProfile | null {
  const values: number[] = []
  for (let i = 0; i < track.f0.length; i += 1) if (track.f0[i] > 0) values.push(toSemitone(track.f0[i]))
  if (values.length * track.step < 0.08) return profile
  const sorted = [...values].sort((a, b) => a - b)
  const top = sorted[Math.floor(sorted.length * 0.9)]
  // Старые попытки понемногу забываются: голос к вечеру садится, микрофон меняется.
  const bins = profile ? profile.bins.map((value) => value * 0.985) : new Array<number>(BINS).fill(0)
  const weight = 1 / values.length
  for (const value of values) {
    // Скрип на октаву ниже диапазон не расширяет.
    if (value < top - 13) continue
    const index = Math.floor((value - BIN_FROM) / BIN)
    if (index >= 0 && index < BINS) bins[index] += weight * 100
  }
  return { bins, n: (profile?.n ?? 0) + 1 }
}
