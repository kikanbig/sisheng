import { openDB, type IDBPDatabase } from 'idb'
import { builtinLists, builtinWords } from '../data/catalog'
import { COURSE_LIST_ID, COURSE_VERSION } from '../data/course'
import type { VoiceProfile } from './tone'
import type { BackupFile, DayStats, Settings, SrsCard, Word, WordList } from '../types'
import { DEFAULT_VOICE } from './voices'

const DB = 'sisheng'
type Schema = {
  words: { key: string; value: Word }
  lists: { key: string; value: WordList }
  srs: { key: string; value: SrsCard }
  kv: { key: string; value: unknown }
  audio: { key: string; value: { blob: Blob; at: number } }
}

export const defaultSettings = (): Settings => ({
  voice: DEFAULT_VOICE,
  mixVoices: false,
  speed: 'steady',
  newPerDay: 8,
  dailyGoal: 30,
  theme: 'paper',
  studyLists: [COURSE_LIST_ID],
  onboardingDone: false,
})

let dbPromise: Promise<IDBPDatabase<Schema>> | null = null

async function init(): Promise<IDBPDatabase<Schema>> {
  const db = await openDB<Schema>(DB, 1, {
    upgrade(database) {
      database.createObjectStore('words', { keyPath: 'id' })
      database.createObjectStore('lists', { keyPath: 'id' })
      database.createObjectStore('srs', { keyPath: 'id' })
      database.createObjectStore('kv')
      database.createObjectStore('audio')
    },
  })
  const extra = await import('../data/hsk-extra.ts')
  const tx = db.transaction(['words', 'lists', 'srs', 'kv'], 'readwrite')
  const freshLessons: string[] = []
  const lists = tx.objectStore('lists')
  for (const list of [...builtinLists, ...extra.extraLists]) {
    const existing = await lists.get(list.id)
    if (!existing && list.id.startsWith('lesson')) freshLessons.push(list.id)
    await lists.put(list)
  }
  const words = tx.objectStore('words')
  for (const word of builtinWords) {
    if (!(await words.get(word.id))) await words.put(word)
  }
  const seeded = await tx.objectStore('kv').get('seed')
  if (seeded !== 'hsk6-v1') {
    const incoming = extra.extraWords()
    await Promise.all(incoming.map((word) => words.put(word)))
    await tx.objectStore('kv').put('hsk6-v1', 'seed')
  }
  const bookSeed = await tx.objectStore('kv').get('bookLessonsSeed')
  if (bookSeed !== 'printed-63-288-v2') {
    await Promise.all(
      builtinWords
        .filter((word) => /^lesson(?:[3-9]|1[01])$/.test(word.listId))
        .map((word) => words.put(word)),
    )
    await tx.objectStore('kv').put('printed-63-288-v2', 'bookLessonsSeed')
  }
  const lesson2Seed = await tx.objectStore('kv').get('lesson2Seed')
  if (lesson2Seed !== 'printed-25-62-v1') {
    await Promise.all(builtinWords.filter((word) => word.listId === 'lesson2').map((word) => words.put(word)))
    const srs = tx.objectStore('srs')
    const oldCards = (await srs.getAll()).filter((card) => card.wordId.startsWith('l2:'))
    await Promise.all(oldCards.map((card) => srs.delete(card.id)))
    await tx.objectStore('kv').put('printed-25-62-v1', 'lesson2Seed')
  }
  const courseSeed = await tx.objectStore('kv').get('courseSeed')
  if (courseSeed !== COURSE_VERSION) {
    await Promise.all(builtinWords.filter((word) => word.listId === COURSE_LIST_ID).map((word) => words.put(word)))
    await tx.objectStore('kv').put(COURSE_VERSION, 'courseSeed')
  }
  if (courseSeed === undefined) {
    // Курс заменил программу по учебнику: в очередь идут его слова и свои списки,
    // а списки учебника остаются в архиве вместе с накопленной памятью.
    const saved = (await tx.objectStore('kv').get('settings')) as Settings | undefined
    if (saved) {
      const builtin = new Set([...builtinLists, ...extra.extraLists].map((list) => list.id))
      const own = saved.studyLists.filter((id) => !builtin.has(id))
      await tx.objectStore('kv').put({ ...saved, studyLists: [COURSE_LIST_ID, ...own] }, 'settings')
    }
  }
  if (freshLessons.length && courseSeed !== undefined) {
    const saved = (await tx.objectStore('kv').get('settings')) as Settings | undefined
    const lessonIds = builtinLists.filter((list) => list.id.startsWith('lesson')).map((list) => list.id)
    if (saved) {
      const lessons = lessonIds.filter((id) => saved.studyLists.includes(id) || freshLessons.includes(id))
      const rest = saved.studyLists.filter((id) => !lessonIds.includes(id))
      await tx.objectStore('kv').put({ ...saved, studyLists: [...lessons, ...rest] }, 'settings')
    }
  }
  await tx.done
  return db
}

export function getDb() {
  if (!dbPromise) dbPromise = init()
  return dbPromise
}

export async function loadAll() {
  const db = await getDb()
  const [words, lists, srs, settings, stats, newSeen, favorites, workbook, course, voice] = await Promise.all([
    db.getAll('words'),
    db.getAll('lists'),
    db.getAll('srs'),
    db.get('kv', 'settings') as Promise<Settings | undefined>,
    db.get('kv', 'stats') as Promise<{ streak: number; lastStudy: string; days: DayStats } | undefined>,
    db.get('kv', 'newSeen') as Promise<Record<string, number> | undefined>,
    db.get('kv', 'favorites') as Promise<string[] | undefined>,
    db.get('kv', 'workbook') as Promise<Record<string, number> | undefined>,
    db.get('kv', 'course') as Promise<CourseProgress | undefined>,
    db.get('kv', 'voice') as Promise<VoiceState | undefined>,
  ])
  return {
    words,
    lists,
    srs,
    settings: { ...defaultSettings(), ...(settings ?? {}) },
    stats: stats ?? { streak: 0, lastStudy: '', days: {} },
    newSeen: newSeen ?? {},
    favorites: favorites ?? [],
    workbook: workbook ?? {},
    course: course ?? {},
    voice: voice ?? emptyVoice(),
  }
}

/** Пройденные уроки курса: когда и с какой точностью. */
export type CourseProgress = Record<string, { at: number; score: number }>

/** Голос ученика и счёт попыток по тонам и парам тонов: [удачно, всего]. */
export type VoiceState = {
  profile: VoiceProfile | null
  tones: Record<string, [number, number]>
  pairs: Record<string, [number, number]>
}

export const emptyVoice = (): VoiceState => ({ profile: null, tones: {}, pairs: {} })

export async function saveCourse(progress: CourseProgress) {
  const db = await getDb()
  await db.put('kv', progress, 'course')
}

export async function saveVoice(voice: VoiceState) {
  const db = await getDb()
  await db.put('kv', voice, 'voice')
}

export async function saveFavorites(ids: string[]) {
  const db = await getDb()
  await db.put('kv', ids, 'favorites')
}

export async function saveWorkbook(progress: Record<string, number>) {
  const db = await getDb()
  await db.put('kv', progress, 'workbook')
}

export async function saveSettings(settings: Settings) {
  const db = await getDb()
  await db.put('kv', settings, 'settings')
}

export async function saveStats(stats: { streak: number; lastStudy: string; days: DayStats }) {
  const db = await getDb()
  await db.put('kv', stats, 'stats')
}

export async function saveNewSeen(map: Record<string, number>) {
  const db = await getDb()
  await db.put('kv', map, 'newSeen')
}

export async function saveCard(card: SrsCard) {
  const db = await getDb()
  await db.put('srs', card)
}

export async function deleteCard(id: string) {
  const db = await getDb()
  await db.delete('srs', id)
}

export async function saveWord(word: Word) {
  const db = await getDb()
  await db.put('words', word)
}

export async function deleteWord(id: string) {
  const db = await getDb()
  const srs = await db.getAll('srs')
  const tx = db.transaction(['words', 'srs'], 'readwrite')
  await tx.objectStore('words').delete(id)
  for (const card of srs) {
    if (card.wordId === id) await tx.objectStore('srs').delete(card.id)
  }
  await tx.done
}

export async function saveList(list: WordList) {
  const db = await getDb()
  await db.put('lists', list)
}

export async function deleteList(id: string) {
  const db = await getDb()
  const words = (await db.getAll('words')).filter((word) => word.listId === id)
  const srs = await db.getAll('srs')
  const ids = new Set(words.map((word) => word.id))
  const tx = db.transaction(['lists', 'words', 'srs'], 'readwrite')
  await tx.objectStore('lists').delete(id)
  for (const word of words) await tx.objectStore('words').delete(word.id)
  for (const card of srs) if (ids.has(card.wordId)) await tx.objectStore('srs').delete(card.id)
  await tx.done
}

export async function resetProgress() {
  const db = await getDb()
  await db.clear('srs')
  await db.put('kv', { streak: 0, lastStudy: '', days: {} }, 'stats')
  await db.put('kv', {}, 'newSeen')
  await db.put('kv', {}, 'course')
}

export async function cacheAudio(key: string, blob: Blob) {
  const db = await getDb()
  await db.put('audio', { blob, at: Date.now() }, key)
  const all = await db.getAllKeys('audio')
  if (all.length > 160) {
    const rows = await Promise.all(all.map(async (id) => ({ id, at: (await db.get('audio', id))?.at ?? 0 })))
    rows.sort((a, b) => a.at - b.at)
    for (const row of rows.slice(0, rows.length - 140)) await db.delete('audio', row.id)
  }
}

export async function readAudio(key: string) {
  const db = await getDb()
  return (await db.get('audio', key))?.blob
}

export async function exportBackup(): Promise<BackupFile> {
  const data = await loadAll()
  return {
    version: 1,
    exportedAt: Date.now(),
    lists: data.lists.filter((list) => !list.builtin),
    words: data.words.filter((word) => !word.id.startsWith('hsk:') && !word.id.startsWith('tone:') && !word.id.startsWith('c:')),
    srs: data.srs,
  }
}

export async function importBackup(file: BackupFile) {
  if (file.version !== 1 || !Array.isArray(file.words) || !Array.isArray(file.lists)) {
    throw new Error('Непонятный файл')
  }
  const db = await getDb()
  const tx = db.transaction(['words', 'lists', 'srs'], 'readwrite')
  for (const list of file.lists) {
    if (!list?.id || list.builtin) continue
    if (!(await tx.objectStore('lists').get(list.id))) await tx.objectStore('lists').put(list)
  }
  for (const word of file.words) {
    if (!word?.id || !word.hanzi || !word.listId) continue
    if (!(await tx.objectStore('words').get(word.id))) await tx.objectStore('words').put(word)
  }
  for (const card of file.srs ?? []) {
    if (!card?.id || !card.wordId) continue
    await tx.objectStore('srs').put(card)
  }
  await tx.done
}
