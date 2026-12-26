import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { builtinWords } from './data/catalog'
import { COURSE_LIST_ID, LESSONS } from './data/course'
import {
  deleteCard,
  deleteList,
  deleteWord,
  emptyVoice,
  exportBackup,
  importBackup,
  loadAll,
  resetProgress,
  saveCard,
  saveCourse,
  saveList,
  saveFavorites,
  saveNewSeen,
  saveSettings,
  saveStats,
  saveVoice,
  saveWord,
  type CourseProgress,
  type VoiceState,
} from './lib/db'
import { learnVoice, type Verdict } from './lib/tone'
import { voiceById } from './lib/voices'
import type { PitchTrack } from './lib/pitch'
import { buildQueue, cardId, freshCard, reviewCard, todayKey, yesterdayKey, type QueueItem } from './lib/srs'
import type { BackupFile, DayStats, Grade, Mode, Settings, Speed, SrsCard, Word, WordList } from './types'

type Stats = { streak: number; lastStudy: string; days: DayStats }

type Session = {
  items: QueueItem[]
  index: number
  mode: Mode
  again: number
  good: number
  drill?: boolean
  title?: string
  startedAt: number
  missed: string[]
  history: Snapshot[]
}

type Snapshot = {
  session: Omit<Session, 'history'>
  card: { id: string; prev: SrsCard | null } | null
  stats: Stats
  newSeen: Record<string, number>
}

export type PracticeWord = { hanzi: string; pinyin?: string; ru?: string }

type Store = {
  ready: boolean
  error: string
  words: Word[]
  /** слова, которые сейчас могут прийти карточкой */
  pool: Word[]
  lists: WordList[]
  cards: SrsCard[]
  settings: Settings
  stats: Stats
  newSeen: Record<string, number>
  favorites: string[]
  tab: 'path' | 'voice' | 'today' | 'lists' | 'dict' | 'progress'
  course: CourseProgress
  /** открытый урок курса */
  lesson: string | null
  openLesson: (id: string) => void
  closeLesson: () => void
  completeLesson: (id: string, score: number) => void
  /** ответ в уроке или тренировке голоса идёт в цель дня и серию */
  bump: () => void
  voice: VoiceState
  hearVoice: (track: PitchTrack, verdict: Verdict | null, pairKey?: string) => void
  resetVoice: () => void
  session: Session | null
  practice: PracticeWord | null
  openPractice: (word: PracticeWord) => void
  closePractice: () => void
  setTab: (tab: Store['tab']) => void
  updateSettings: (patch: Partial<Settings>) => void
  countsFor: (mode: Mode) => { due: number; fresh: number }
  startSession: (mode: Mode, ahead?: number) => boolean
  startDrill: (listId: string) => boolean
  startWords: (words: Word[], title: string) => boolean
  endSession: () => void
  checkpoint: (word: Word | null, mode: Mode) => void
  undo: () => void
  grade: (word: Word, mode: Mode, grade: Grade) => void
  pushAgain: (item: QueueItem) => void
  skipAhead: (wordId: string) => void
  advance: () => void
  addList: (name: string) => string
  removeList: (id: string) => void
  addWord: (word: Word) => void
  removeWord: (id: string) => void
  toggleFavorite: (id: string) => void
  downloadBackup: () => Promise<void>
  restoreBackup: (file: BackupFile) => Promise<void>
  wipeProgress: () => Promise<void>
}

const Ctx = createContext<Store | null>(null)

export function useStore() {
  const value = useContext(Ctx)
  if (!value) throw new Error('store')
  return value
}

function budgetLeft(newSeen: Record<string, number>, mode: Mode, perDay: number) {
  const used = newSeen[`${todayKey()}:${mode}`] || 0
  return Math.max(0, perDay - used)
}

const wordRank = new Map(builtinWords.map((word, index) => [word.id, index]))
const LIST_RANK = ['course', 'hsk1', 'hskp1', 'hsk2', 'hskp2', 'hsk3', 'hskp3', 'hsk4', 'hsk5', 'hsk6', 'tones']

const extraRank = (level: number, index: number) => 30000 + level * 100000 + index

// Фразы уровня идут вперемешку с его словами: реплика приходит через каждые два-три слова.
// Пара чисел — место первого слова уровня в общем порядке и число слов уровня.
const phraseRank = new Map<string, number>()
{
  const hsk1 = builtinWords.filter((word) => word.listId === 'hsk1')
  const spans: Record<string, [number, number]> = {
    hskp1: [wordRank.get(hsk1[0].id) ?? 0, hsk1.length],
    hskp2: [extraRank(2, 0), 150],
    hskp3: [extraRank(3, 150), 299],
  }
  for (const [listId, [start, size]] of Object.entries(spans)) {
    const deck = builtinWords.filter((word) => word.listId === listId)
    deck.forEach((word, index) => phraseRank.set(word.id, start + ((index + 1) * size) / (deck.length + 1) - 0.5))
  }
}

function studyRank(id: string) {
  const phrase = phraseRank.get(id)
  if (phrase !== undefined) return phrase
  const known = wordRank.get(id)
  if (known !== undefined) return known
  const match = id.match(/^hsk(\d):(\d+):/)
  if (match) return extraRank(Number(match[1]), Number(match[2]))
  return 900000
}

/** Колоды слов HSK: слово, уже пройденное в курсе, в них не дублируется. */
const isWordDeck = (listId: string) => /^hsk\d$/.test(listId)

function byStudyOrder(list: Word[]) {
  return list.slice().sort((a, b) => studyRank(a.id) - studyRank(b.id) || a.hanzi.localeCompare(b.hanzi, 'zh'))
}

function sortLists(lists: WordList[]) {
  return lists.slice().sort((a, b) => {
    const ai = LIST_RANK.indexOf(a.id)
    const bi = LIST_RANK.indexOf(b.id)
    return (ai < 0 ? 40 : ai) - (bi < 0 ? 40 : bi) || a.createdAt - b.createdAt
  })
}

function applyTheme(theme: Settings['theme']) {
  document.documentElement.dataset.theme = theme
  document.documentElement.classList.toggle('dark', theme === 'night')
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', theme === 'night' ? '#070913' : '#f8f7f4')
}

function coerceSpeed(value: string | undefined): Speed {
  if (value === 'slow' || value === 'steady' || value === 'clear' || value === 'brisk') return value
  if (value === 'normal') return 'clear'
  return 'steady'
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [words, setWords] = useState<Word[]>([])
  const [lists, setLists] = useState<WordList[]>([])
  const [cards, setCards] = useState<SrsCard[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [stats, setStats] = useState<Stats>({ streak: 0, lastStudy: '', days: {} })
  const [newSeen, setNewSeen] = useState<Record<string, number>>({})
  const [favorites, setFavorites] = useState<string[]>([])
  const [tab, setTab] = useState<Store['tab']>('path')
  const [course, setCourse] = useState<CourseProgress>({})
  const [lesson, setLesson] = useState<string | null>(null)
  const [voice, setVoice] = useState<VoiceState>(emptyVoice())
  const [session, setSession] = useState<Session | null>(null)
  const [practice, setPractice] = useState<PracticeWord | null>(null)

  useEffect(() => {
    loadAll()
      .then((data) => {
        setWords(data.words)
        setLists(sortLists(data.lists))
        setCards(data.srs)
        setSettings({ ...data.settings, speed: coerceSpeed(data.settings.speed), voice: voiceById(data.settings.voice).id })
        setStats(data.stats)
        setNewSeen(data.newSeen)
        setFavorites(data.favorites)
        setCourse(data.course)
        setVoice(data.voice)
        applyTheme(data.settings.theme)
        setReady(true)
      })
      .catch(() => setError('Не удалось открыть память браузера. Открой приложение не в приватном окне.'))
  }, [])

  const ordered = useMemo(() => byStudyOrder(words), [words])
  // Слова курса попадают в карточки только после своего урока,
  // а то же слово из колоды HSK после этого урока в очередь уже не идёт.
  const pool = useMemo(() => {
    const passed = LESSONS.filter((item) => course[item.id]).flatMap((item) => item.words)
    const open = new Set(passed.map((word) => word.id))
    const taught = new Set(passed.map((word) => word.hanzi))
    return ordered.filter((word) =>
      word.listId === COURSE_LIST_ID ? open.has(word.id) : !(isWordDeck(word.listId) && taught.has(word.hanzi)),
    )
  }, [ordered, course])
  const cardMap = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards])

  const countsFor = (mode: Mode) => {
    if (!settings) return { due: 0, fresh: 0 }
    const queue = buildQueue({
      words: pool,
      cards: cardMap,
      mode,
      listIds: settings.studyLists,
      newBudget: budgetLeft(newSeen, mode, settings.newPerDay),
    })
    return { due: queue.due, fresh: Math.min(queue.fresh, budgetLeft(newSeen, mode, settings.newPerDay)) }
  }

  const updateSettings = (patch: Partial<Settings>) => {
    if (!settings) return
    const next = { ...settings, ...patch, speed: coerceSpeed((patch.speed ?? settings.speed) as string) }
    setSettings(next)
    applyTheme(next.theme)
    void saveSettings(next)
  }

  const startSession = (mode: Mode, ahead = 0) => {
    if (!settings) return false
    const queue = buildQueue({
      words: pool,
      cards: cardMap,
      mode,
      listIds: settings.studyLists,
      newBudget: budgetLeft(newSeen, mode, settings.newPerDay),
      ahead,
    })
    if (!queue.items.length) return false
    setSession({ items: queue.items, index: 0, mode, again: 0, good: 0, startedAt: Date.now(), missed: [], history: [] })
    return true
  }

  const startWords = (pick: Word[], title: string) => {
    const items = pick.filter((word) => word.kind !== 'tone').map((word) => ({ word, teach: false }))
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const swap = items[i]
      items[i] = items[j]
      items[j] = swap
    }
    if (!items.length) return false
    setSession({ items, index: 0, mode: 'read', again: 0, good: 0, drill: true, title, startedAt: Date.now(), missed: [], history: [] })
    return true
  }

  const startDrill = (listId: string) => startWords(ordered.filter((word) => word.listId === listId), 'Все слова')

  const checkpoint: Store['checkpoint'] = (word, mode) => {
    if (!session) return
    const { history, ...rest } = session
    const id = word ? cardId(word.id, mode) : null
    const snap: Snapshot = {
      session: rest,
      card: id ? { id, prev: cardMap.get(id) ?? null } : null,
      stats,
      newSeen,
    }
    setSession((current) => (current ? { ...current, history: [...history.slice(-19), snap] } : current))
  }

  const undo = () => {
    const snap = session?.history.at(-1)
    if (!session || !snap) return
    setSession({ ...snap.session, history: session.history.slice(0, -1) })
    if (snap.card) {
      const { id, prev } = snap.card
      setCards((current) => (prev ? [...current.filter((card) => card.id !== id), prev] : current.filter((card) => card.id !== id)))
      void (prev ? saveCard(prev) : deleteCard(id))
    }
    setStats(snap.stats)
    void saveStats(snap.stats)
    setNewSeen(snap.newSeen)
    void saveNewSeen(snap.newSeen)
  }

  const rememberStudy = (wasNew: boolean, mode: Mode) => {
    const today = todayKey()
    setStats((current) => {
      const days = { ...current.days, [today]: (current.days[today] || 0) + 1 }
      for (const key of Object.keys(days)) {
        if (Date.now() - new Date(key).getTime() > 40 * 86400000) delete days[key]
      }
      const next = {
        streak: current.lastStudy === today ? current.streak : current.lastStudy === yesterdayKey() ? current.streak + 1 : 1,
        lastStudy: today,
        days,
      }
      void saveStats(next)
      return next
    })
    if (!wasNew) return
    setNewSeen((current) => {
      const key = `${today}:${mode}`
      const next = { ...current, [key]: (current[key] || 0) + 1 }
      void saveNewSeen(next)
      return next
    })
  }

  const grade: Store['grade'] = (word, mode, value) => {
    const existing = cardMap.get(cardId(word.id, mode))
    const wasNew = !existing || existing.state === 'new'
    const next = reviewCard(existing ?? freshCard(word.id, mode), value)
    setCards((current) => [...current.filter((card) => card.id !== next.id), next])
    void saveCard(next)
    rememberStudy(wasNew, mode)
    setSession((current) =>
      current
        ? {
            ...current,
            again: current.again + (value === 'again' ? 1 : 0),
            good: current.good + (value === 'again' ? 0 : 1),
            missed: value === 'again' && !current.missed.includes(word.id) ? [...current.missed, word.id] : current.missed,
          }
        : current,
    )
  }

  const completeLesson: Store['completeLesson'] = (id, score) => {
    const item = LESSONS.find((row) => row.id === id)
    if (!item) return
    setCourse((current) => {
      const next = { ...current, [id]: { at: Date.now(), score: Math.max(score, current[id]?.score ?? 0) } }
      void saveCourse(next)
      return next
    })
    // Слова урока сразу встают в память: первый повтор придёт через десять минут.
    const fresh: SrsCard[] = []
    for (const word of item.words) {
      for (const mode of ['read', 'listen', 'recall'] as Mode[]) {
        if (!cardMap.has(cardId(word.id, mode))) fresh.push(reviewCard(freshCard(word.id, mode), 'good'))
      }
    }
    if (fresh.length) {
      setCards((current) => [...current, ...fresh])
      fresh.forEach((card) => void saveCard(card))
    }
  }

  const hearVoice: Store['hearVoice'] = (track, verdict, pairKey) => {
    setVoice((current) => {
      const next: VoiceState = { profile: learnVoice(current.profile, track), tones: { ...current.tones }, pairs: { ...current.pairs } }
      if (verdict && !verdict.problem) {
        verdict.syllables.forEach((row) => {
          if (row.mark === 'skip') return
          const [ok, n] = next.tones[row.target] ?? [0, 0]
          next.tones[row.target] = [ok + (row.mark === 'good' ? 1 : row.mark === 'close' ? 0.5 : 0), n + 1]
        })
        if (pairKey) {
          const [ok, n] = next.pairs[pairKey] ?? [0, 0]
          next.pairs[pairKey] = [ok + verdict.score / 100, n + 1]
        }
      }
      void saveVoice(next)
      return next
    })
  }

  const value: Store = {
    ready,
    error,
    words: ordered,
    pool,
    lists,
    cards,
    settings: settings ?? {
      voice: 'zh-CN-XiaoxiaoNeural',
      mixVoices: false,
      speed: 'steady',
      newPerDay: 8,
      dailyGoal: 30,
      theme: 'paper',
      studyLists: [COURSE_LIST_ID],
      onboardingDone: true,
    },
    stats,
    newSeen,
    favorites,
    tab,
    course,
    lesson,
    openLesson: setLesson,
    closeLesson: () => setLesson(null),
    completeLesson,
    bump: () => rememberStudy(false, 'read'),
    voice,
    hearVoice,
    resetVoice: () => {
      const next = emptyVoice()
      setVoice(next)
      void saveVoice(next)
    },
    session,
    practice,
    openPractice: setPractice,
    closePractice: () => setPractice(null),
    setTab,
    updateSettings,
    countsFor,
    startSession,
    startDrill,
    startWords,
    endSession: () => setSession(null),
    checkpoint,
    undo,
    grade,
    pushAgain: (item) => {
      setSession((current) => {
        if (!current) return current
        const items = current.items.slice()
        const ahead = items.slice(current.index + 1).filter((row) => row.word.id === item.word.id).length
        const gap = 10 + Math.floor(Math.random() * 11)
        if (ahead < 2) items.splice(Math.min(items.length, current.index + gap), 0, { ...item, teach: false })
        return { ...current, items }
      })
    },
    skipAhead: (wordId) => {
      setSession((current) => {
        if (!current) return current
        const done = current.items.slice(0, current.index + 1)
        const rest = current.items.slice(current.index + 1).filter((row) => row.word.id !== wordId)
        return { ...current, items: [...done, ...rest] }
      })
    },
    advance: () => setSession((current) => (current ? { ...current, index: current.index + 1 } : current)),
    addList: (name) => {
      const list: WordList = {
        id: `l:${crypto.randomUUID()}`,
        name: name.trim(),
        description: 'Свой список',
        builtin: false,
        createdAt: Date.now(),
      }
      setLists((current) => sortLists([...current, list]))
      void saveList(list)
      if (settings && !settings.studyLists.includes(list.id)) {
        updateSettings({ studyLists: [...settings.studyLists, list.id] })
      }
      return list.id
    },
    removeList: (id) => {
      setLists((current) => current.filter((list) => list.id !== id))
      setWords((current) => current.filter((word) => word.listId !== id))
      setCards((current) => current.filter((card) => words.find((word) => word.id === card.wordId)?.listId !== id))
      if (settings) updateSettings({ studyLists: settings.studyLists.filter((item) => item !== id) })
      void deleteList(id)
    },
    addWord: (word) => {
      setWords((current) => [...current.filter((item) => item.id !== word.id), word])
      void saveWord(word)
    },
    removeWord: (id) => {
      setWords((current) => current.filter((word) => word.id !== id))
      setCards((current) => current.filter((card) => card.wordId !== id))
      setFavorites((current) => {
        if (!current.includes(id)) return current
        const next = current.filter((item) => item !== id)
        void saveFavorites(next)
        return next
      })
      void deleteWord(id)
    },
    toggleFavorite: (id) => {
      setFavorites((current) => {
        const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
        void saveFavorites(next)
        return next
      })
    },
    downloadBackup: async () => {
      const data = await exportBackup()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'sisheng-backup.json'
      link.click()
      URL.revokeObjectURL(url)
    },
    restoreBackup: async (file) => {
      await importBackup(file)
      const data = await loadAll()
      setWords(data.words)
      setLists(data.lists)
      setCards(data.srs)
    },
    wipeProgress: async () => {
      await resetProgress()
      setCards([])
      setStats({ streak: 0, lastStudy: '', days: {} })
      setNewSeen({})
      setCourse({})
    },
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
