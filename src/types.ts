export type Mode = 'read' | 'listen' | 'recall' | 'tones' | 'write'
export type Grade = 'again' | 'hard' | 'good' | 'easy'
export type Speed = 'slow' | 'steady' | 'clear' | 'brisk'
export type Theme = 'paper' | 'night'

export type Example = { hanzi: string; pinyin: string; ru: string }
export type Choice = { hanzi: string; pinyin: string; ru: string }

export type Word = {
  id: string
  listId: string
  hanzi: string
  pinyin: string
  ru: string
  pos?: string
  note?: string
  example?: Example
  kind: 'vocab' | 'tone'
  choices?: Choice[]
}

export type WordList = {
  id: string
  name: string
  description: string
  builtin: boolean
  createdAt: number
}

export type CardState = 'new' | 'learning' | 'review'

export type SrsCard = {
  id: string
  wordId: string
  mode: Mode
  ease: number
  interval: number
  reps: number
  lapses: number
  due: number
  state: CardState
  step: number
  /** когда карточку оценивали в занятии последний раз; у карточек из урока пусто до первого повтора */
  last?: number
  /** интервал, с которого забытое слово продолжит после повторного заучивания */
  kept?: number
}

export type Settings = {
  voice: string
  mixVoices: boolean
  speed: Speed
  newPerDay: number
  dailyGoal: number
  theme: Theme
  studyLists: string[]
  onboardingDone: boolean
}

export type DayStats = Record<string, number>

export type BackupFile = {
  version: 1
  exportedAt: number
  lists: WordList[]
  words: Word[]
  srs: SrsCard[]
  /** Всё остальное, что нужно для переезда на другой телефон. В старых копиях этих полей нет. */
  settings?: Settings
  stats?: { streak: number; lastStudy: string; days: DayStats }
  newSeen?: Record<string, number>
  favorites?: string[]
  course?: Record<string, { at: number; score: number }>
  voice?: unknown
  explained?: Record<string, { at: number; score: number }>
}
