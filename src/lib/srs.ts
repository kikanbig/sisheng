import type { Grade, Mode, SrsCard, Word } from '../types'

export const DAY = 24 * 60 * 60 * 1000

const SKILLS: Mode[] = ['read', 'listen', 'recall', 'write']

export function cardId(wordId: string, mode: Mode): string {
  return `${wordId}:${mode}`
}

export function freshCard(wordId: string, mode: Mode): SrsCard {
  return {
    id: cardId(wordId, mode),
    wordId,
    mode,
    ease: 2.5,
    interval: 0,
    reps: 0,
    lapses: 0,
    due: 0,
    state: 'new',
    step: 0,
  }
}

const MAX_INTERVAL = 365
/** Учебный день начинается в четыре утра: повтор приходит с утра, а не в тот же час, что вчера. */
const DAY_START = 4 * 60 * 60 * 1000

function dueIn(days: number, now: number) {
  const at = new Date(now + days * DAY - DAY_START)
  at.setHours(0, 0, 0, 0)
  return Math.max(now + 60_000, at.getTime() + DAY_START)
}

/** Лёгкое слово отодвигается вдвое, трудное — на четверть. */
const growth = (ease: number) => Math.max(1.25, ease - 0.4)

export function reviewCard(card: SrsCard, grade: Grade, now = Date.now()): SrsCard {
  const ease = card.ease || 2.5
  const next: SrsCard = { ...card, last: now }

  if (grade === 'again') {
    const forgot = card.state === 'review'
    next.ease = Math.max(1.3, ease - (forgot ? 0.2 : 0.1))
    next.lapses = (card.lapses || 0) + (forgot ? 1 : 0)
    // Забытое слово учится быстрее нового: после заучивания остаётся четверть прежнего интервала.
    if (forgot) next.kept = Math.max(1, Math.round((card.interval || 1) / 4))
    next.reps = 0
    next.state = 'learning'
    next.step = 0
    next.interval = 0
    next.due = now + 60_000
    return next
  }

  const toReview = (days: number) => {
    next.interval = Math.min(MAX_INTERVAL, days)
    next.state = 'review'
    next.step = 0
    next.reps = (card.reps || 0) + 1
    next.due = dueIn(next.interval, now)
    delete next.kept
    return next
  }

  if (card.state === 'new' || card.state === 'learning') {
    // «Уже знаю» при знакомстве: слово сразу уходит на несколько дней.
    if (grade === 'easy') return toReview(Math.max(4, card.kept ?? 0))
    if ((card.step || 0) < 1) {
      next.state = 'learning'
      next.step = 1
      next.interval = 0
      next.due = now + 10 * 60_000
      return next
    }
    // Ответ раньше срока ничего нового о памяти не говорит.
    if (now < card.due) return next
    return toReview(card.kept ?? 1)
  }

  const interval = Math.max(1, card.interval || 1)
  if (now < card.due) {
    // Прогон заранее: интервал растёт только от времени, которое слово правда продержалось.
    const held = Math.max(0, now - (card.last ?? card.due - interval * DAY)) / DAY
    const earned = Math.min(MAX_INTERVAL, Math.round(held * growth(ease)))
    if (earned <= interval) return { ...card, last: card.last ?? card.due - interval * DAY }
    return toReview(earned)
  }
  const late = Math.floor((now - card.due) / DAY)
  next.ease = Math.min(2.8, ease + 0.05)
  return toReview(Math.max(interval + 1, Math.round((interval + late / 2) * growth(ease))))
}

export function formatDelay(ms: number): string {
  const abs = Math.max(0, ms)
  const minutes = Math.round(abs / 60000)
  if (minutes < 90) return `${Math.max(1, minutes)} мин`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return `${hours} ч`
  const days = Math.round(hours / 24)
  return `${days} д`
}

/** В общем повторении у каждой карточки свой навык; в занятии по одному навыку поле пустое. */
export type QueueItem = { word: Word; teach: boolean; mode?: Mode }

export function buildQueue(opts: {
  words: Word[]
  cards: Map<string, SrsCard>
  mode: Mode
  listIds: string[]
  newBudget: number
  now?: number
  ahead?: number
}): { items: QueueItem[]; due: number; fresh: number } {
  const now = opts.now ?? Date.now()
  const pool = opts.words.filter((word) => {
    if (opts.mode === 'tones') return word.kind === 'tone'
    return word.kind !== 'tone' && opts.listIds.includes(word.listId)
  })

  const learning: Word[] = []
  const due: Word[] = []
  const fresh: Word[] = []
  const later: { word: Word; due: number }[] = []

  for (const word of pool) {
    const card = opts.cards.get(cardId(word.id, opts.mode))
    if (!card || card.state === 'new') {
      fresh.push(word)
      continue
    }
    if (card.due <= now && card.state === 'learning') learning.push(word)
    else if (card.due <= now) due.push(word)
    else later.push({ word, due: card.due })
  }

  learning.sort((a, b) => (opts.cards.get(cardId(a.id, opts.mode))?.due || 0) - (opts.cards.get(cardId(b.id, opts.mode))?.due || 0))
  due.sort((a, b) => (opts.cards.get(cardId(a.id, opts.mode))?.due || 0) - (opts.cards.get(cardId(b.id, opts.mode))?.due || 0))

  const news = fresh.slice(0, Math.max(0, opts.newBudget))
  // Знакомство со словом одно на все навыки: если слово уже было в другом режиме, сразу проверка.
  const met = (word: Word) =>
    SKILLS.some((mode) => mode !== opts.mode && (opts.cards.get(cardId(word.id, mode))?.state ?? 'new') !== 'new')
  const items: QueueItem[] =
    opts.mode === 'write'
      ? [...learning, ...due, ...news].map((word) => ({ word, teach: false }))
      : [
          ...news.filter((word) => !met(word)).map((word) => ({ word, teach: true })),
          ...learning.map((word) => ({ word, teach: false })),
          ...due.map((word) => ({ word, teach: false })),
          ...news.map((word) => ({ word, teach: false })),
        ]

  const ahead = opts.ahead ?? 0
  if (ahead > 0 && items.filter((item) => !item.teach).length === 0) {
    later.sort((a, b) => a.due - b.due)
    for (const row of later.slice(0, ahead)) items.push({ word: row.word, teach: false })
  }

  return { items, due: learning.length + due.length, fresh: fresh.length }
}

export const DAILY_MODES: Mode[] = ['read', 'listen', 'recall']
/** Столько слов приходит за один подход: большой долг делится на части. */
export const DAILY_CAP = 30

/**
 * Одно повторение на день вместо трёх очередей. Слово приходит один раз в день
 * и в том навыке, который сейчас слабее: соседние навыки подсказали бы друг другу ответ.
 */
export function buildDaily(opts: {
  words: Word[]
  cards: Map<string, SrsCard>
  listIds: string[]
  /** сколько новых карточек ещё можно начать сегодня в каждом навыке */
  budget: (mode: Mode) => number
  now?: number
  cap?: number
}): { items: QueueItem[]; due: number; fresh: number; grow: number } {
  const now = opts.now ?? Date.now()
  const cap = opts.cap ?? DAILY_CAP
  const today = todayKey(new Date(now))
  const isToday = (card: SrsCard) => card.last !== undefined && todayKey(new Date(card.last)) === today
  const lists = new Set(opts.listIds)

  const learning: { word: Word; card: SrsCard }[] = []
  const due: { word: Word; card: SrsCard; urgency: number }[] = []
  const fresh: { word: Word; met: boolean }[] = []
  const grow: { word: Word; mode: Mode }[] = []

  for (const word of opts.words) {
    if (word.kind === 'tone' || !lists.has(word.listId)) continue
    const rows = DAILY_MODES.map((mode) => opts.cards.get(cardId(word.id, mode))).filter(
      (card): card is SrsCard => Boolean(card) && card!.state !== 'new',
    )
    if (!rows.length) {
      fresh.push({ word, met: (opts.cards.get(cardId(word.id, 'write'))?.state ?? 'new') !== 'new' })
      continue
    }
    const touched = rows.some(isToday)
    const ready = rows.filter((card) => card.due <= now)
    const step = ready
      .filter((card) => card.state === 'learning' && (!touched || isToday(card)))
      .sort((a, b) => a.step - b.step || a.due - b.due)[0]
    if (step) {
      learning.push({ word, card: step })
      continue
    }
    if (touched) continue
    const urgent = ready
      .map((card) => ({ word, card, urgency: (now - card.due) / DAY / Math.max(1, card.interval) }))
      .sort((a, b) => b.urgency - a.urgency)[0]
    if (urgent) {
      due.push(urgent)
      continue
    }
    const missing = (['listen', 'recall', 'read'] as Mode[]).find((mode) => !rows.some((card) => card.mode === mode))
    if (missing && rows.some((card) => card.state === 'review')) grow.push({ word, mode: missing })
  }

  learning.sort((a, b) => a.card.step - b.card.step || a.card.due - b.card.due)
  due.sort((a, b) => b.urgency - a.urgency)
  const old = [...learning, ...due]
  const taken = old.slice(0, cap)

  // Знакомое слово открывает следующий навык, когда на это остаётся место и дневной запас.
  const left = Object.fromEntries(DAILY_MODES.map((mode) => [mode, Math.max(0, opts.budget(mode))])) as Record<Mode, number>
  const news = fresh.slice(0, left.read)
  left.read -= news.length
  const opened = grow
    .filter((row) => {
      left[row.mode] -= 1
      return left[row.mode] >= 0
    })
    .slice(0, Math.max(0, cap - taken.length))

  return {
    items: [
      ...news.filter((row) => !row.met).map((row) => ({ word: row.word, teach: true, mode: 'read' as Mode })),
      ...taken.map((row) => ({ word: row.word, teach: false, mode: row.card.mode })),
      ...opened.map((row) => ({ word: row.word, teach: false, mode: row.mode })),
      ...news.map((row) => ({ word: row.word, teach: false, mode: 'read' as Mode })),
    ],
    due: old.length,
    fresh: news.length,
    grow: opened.length,
  }
}

export function wordsLabel(n: number): string {
  const n10 = n % 10
  const n100 = n % 100
  if (n10 === 1 && n100 !== 11) return 'слово'
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return 'слова'
  return 'слов'
}

export function phrasesLabel(n: number): string {
  const n10 = n % 10
  const n100 = n % 100
  if (n10 === 1 && n100 !== 11) return 'фраза'
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return 'фразы'
  return 'фраз'
}

export function dayWord(n: number): string {
  const n10 = n % 10
  const n100 = n % 100
  if (n10 === 1 && n100 !== 11) return 'день'
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return 'дня'
  return 'дней'
}

export function todayKey(now = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function yesterdayKey(now = new Date()): string {
  return todayKey(new Date(now.getTime() - DAY))
}
