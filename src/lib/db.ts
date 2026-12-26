import { openDB, type IDBPDatabase } from 'idb'
import { builtinLists, builtinWords } from '../data/catalog'
import { COURSE_LIST_ID, COURSE_VERSION } from '../data/course'
import type { VoiceProfile } from './tone'
import type { LessonDraft } from './lesson-plan'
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

/** Меняется, когда встроенные фразы нужно записать в базу заново. */
const PHRASE_SEED = 'v1'

const isBookList = (id: string) => /^lesson\d+$/.test(id)

/** Слово, которое добавил сам ученик: у него случайный идентификатор, у слов курса — иероглифы. */
export const isOwnWord = (word: Word) => /^c:[0-9a-f]{8}-[0-9a-f]{4}-/.test(word.id)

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
  const lists = tx.objectStore('lists')
  const words = tx.objectStore('words')
  const kv = tx.objectStore('kv')
  for (const list of [...builtinLists, ...extra.extraLists]) await lists.put(list)
  for (const word of builtinWords) {
    if (!(await words.get(word.id))) await words.put(word)
  }
  if ((await kv.get('seed')) !== extra.EXTRA_SEED) {
    await Promise.all(extra.extraWords().map((word) => words.put(word)))
    await kv.put(extra.EXTRA_SEED, 'seed')
  }
  const courseSeed = await kv.get('courseSeed')
  if (courseSeed !== COURSE_VERSION) {
    await Promise.all(builtinWords.filter((word) => word.listId === COURSE_LIST_ID).map((word) => words.put(word)))
    await kv.put(COURSE_VERSION, 'courseSeed')
  }
  if (courseSeed === undefined) {
    // Курс стал основной программой: в очереди остаются его слова и свои списки.
    const saved = (await kv.get('settings')) as Settings | undefined
    if (saved) {
      const builtin = new Set([...builtinLists, ...extra.extraLists].map((list) => list.id))
      const own = saved.studyLists.filter((id) => !builtin.has(id) && !isBookList(id))
      await kv.put({ ...saved, studyLists: [COURSE_LIST_ID, ...own] }, 'settings')
    }
  }
  if ((await kv.get('phraseSeed')) !== PHRASE_SEED) {
    await Promise.all(builtinWords.filter((word) => /^hskp\d$/.test(word.listId)).map((word) => words.put(word)))
    await kv.put(PHRASE_SEED, 'phraseSeed')
  }
  if ((await kv.get('bookPurge')) !== 'v1') {
    // Списки по учебнику и тетрадь убраны из приложения: вместе с ними уходят их слова,
    // карточки этих слов, отметки в избранном и место в очереди.
    const gone = new Set<string>()
    for (const word of await words.getAll()) {
      if (!isBookList(word.listId)) continue
      gone.add(word.id)
      await words.delete(word.id)
    }
    for (const key of await lists.getAllKeys()) {
      if (isBookList(key)) await lists.delete(key)
    }
    const alive = new Set(await words.getAllKeys())
    const srs = tx.objectStore('srs')
    for (const card of await srs.getAll()) {
      if (!alive.has(card.wordId)) await srs.delete(card.id)
    }
    const favorites = (await kv.get('favorites')) as string[] | undefined
    if (favorites?.some((id) => gone.has(id))) await kv.put(favorites.filter((id) => !gone.has(id)), 'favorites')
    const saved = (await kv.get('settings')) as Settings | undefined
    if (saved?.studyLists?.some(isBookList)) {
      const studyLists = saved.studyLists.filter((id) => !isBookList(id))
      await kv.put({ ...saved, studyLists: studyLists.length ? studyLists : [COURSE_LIST_ID] }, 'settings')
    }
    for (const key of ['workbook', 'bookLessonsSeed', 'lesson2Seed']) await kv.delete(key)
    await kv.put('v1', 'bookPurge')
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
  const [words, lists, srs, settings, stats, newSeen, favorites, course, voice, explained, drafts, backupAt] = await Promise.all([
    db.getAll('words'),
    db.getAll('lists'),
    db.getAll('srs'),
    db.get('kv', 'settings') as Promise<Settings | undefined>,
    db.get('kv', 'stats') as Promise<{ streak: number; lastStudy: string; days: DayStats } | undefined>,
    db.get('kv', 'newSeen') as Promise<Record<string, number> | undefined>,
    db.get('kv', 'favorites') as Promise<string[] | undefined>,
    db.get('kv', 'course') as Promise<CourseProgress | undefined>,
    db.get('kv', 'voice') as Promise<VoiceState | undefined>,
    db.get('kv', 'explained') as Promise<ExplainedProgress | undefined>,
    db.get('kv', 'drafts') as Promise<LessonDrafts | undefined>,
    db.get('kv', 'backupAt') as Promise<number | undefined>,
  ])
  return {
    words,
    lists,
    srs,
    settings: { ...defaultSettings(), ...(settings ?? {}) },
    stats: stats ?? { streak: 0, lastStudy: '', days: {} },
    newSeen: newSeen ?? {},
    favorites: favorites ?? [],
    course: course ?? {},
    voice: voice ?? emptyVoice(),
    explained: explained ?? {},
    drafts: drafts ?? {},
    backupAt: backupAt ?? 0,
  }
}

/** Разборы, пройденные до конца с проверкой. */
export type ExplainedProgress = Record<string, { at: number; score: number }>

/** Начатые и не законченные уроки. */
export type LessonDrafts = Record<string, LessonDraft>

/** Пройденные уроки курса: когда и с какой точностью. */
export type CourseProgress = Record<string, { at: number; score: number }>

/** Голос ученика и счёт попыток по тонам и парам тонов: [удачно, всего]. */
export type VoiceState = {
  profile: VoiceProfile | null
  tones: Record<string, [number, number]>
  pairs: Record<string, [number, number]>
  /** сколько раз голос проверялся сегодня */
  day?: { key: string; n: number }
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

export async function saveExplained(explained: ExplainedProgress) {
  const db = await getDb()
  await db.put('kv', explained, 'explained')
}

export async function saveDrafts(drafts: LessonDrafts) {
  const db = await getDb()
  await db.put('kv', drafts, 'drafts')
}

export async function saveBackupAt(at: number) {
  const db = await getDb()
  await db.put('kv', at, 'backupAt')
}

export async function saveFavorites(ids: string[]) {
  const db = await getDb()
  await db.put('kv', ids, 'favorites')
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
  await db.put('kv', {}, 'explained')
  await db.put('kv', {}, 'drafts')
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
  const own = data.lists.filter((list) => !list.builtin)
  const ownIds = new Set(own.map((list) => list.id))
  return {
    version: 1,
    exportedAt: Date.now(),
    lists: own,
    // Встроенные колоды приложение восстановит само: в копию идут свои списки и свои слова.
    words: data.words.filter((word) => ownIds.has(word.listId) || isOwnWord(word)),
    srs: data.srs,
    settings: data.settings,
    stats: data.stats,
    newSeen: data.newSeen,
    favorites: data.favorites,
    course: data.course,
    voice: data.voice,
    explained: data.explained,
  }
}

/** Копия дополняет то, что уже есть: из двух записей об одном и том же остаётся более свежая. */
function newer<T extends { at: number }>(mine: Record<string, T> = {}, theirs: Record<string, T> = {}) {
  const out = { ...mine }
  for (const [id, row] of Object.entries(theirs)) if (row && (!out[id] || row.at > out[id].at)) out[id] = row
  return out
}

export async function importBackup(file: BackupFile) {
  if (file.version !== 1 || !Array.isArray(file.words) || !Array.isArray(file.lists)) {
    throw new Error('Непонятный файл')
  }
  const db = await getDb()
  const tx = db.transaction(['words', 'lists', 'srs', 'kv'], 'readwrite')
  for (const list of file.lists) {
    if (!list?.id || list.builtin) continue
    if (!(await tx.objectStore('lists').get(list.id))) await tx.objectStore('lists').put(list)
  }
  for (const word of file.words) {
    if (!word?.id || !word.hanzi || !word.listId || isBookList(word.listId)) continue
    if (!(await tx.objectStore('words').get(word.id))) await tx.objectStore('words').put(word)
  }
  for (const card of file.srs ?? []) {
    if (!card?.id || !card.wordId) continue
    const mine = await tx.objectStore('srs').get(card.id)
    if (mine && (mine.last ?? 0) > (card.last ?? 0)) continue
    await tx.objectStore('srs').put(card)
  }
  const kv = tx.objectStore('kv')
  if (file.course) await kv.put(newer((await kv.get('course')) as CourseProgress | undefined, file.course), 'course')
  if (file.explained) await kv.put(newer((await kv.get('explained')) as ExplainedProgress | undefined, file.explained), 'explained')
  if (Array.isArray(file.favorites)) {
    const mine = ((await kv.get('favorites')) as string[] | undefined) ?? []
    await kv.put([...new Set([...mine, ...file.favorites])], 'favorites')
  }
  if (file.stats?.days) {
    const mine = (await kv.get('stats')) as typeof file.stats | undefined
    const fresher = mine && mine.lastStudy > file.stats.lastStudy ? mine : file.stats
    const days = { ...file.stats.days }
    for (const [day, n] of Object.entries(mine?.days ?? {})) days[day] = Math.max(n, days[day] ?? 0)
    await kv.put({ ...fresher, days }, 'stats')
  }
  if (file.newSeen) await kv.put({ ...file.newSeen, ...((await kv.get('newSeen')) as Record<string, number> | undefined) }, 'newSeen')
  if (file.voice && !((await kv.get('voice')) as VoiceState | undefined)?.profile) await kv.put(file.voice, 'voice')
  if (file.settings) await kv.put({ ...defaultSettings(), ...file.settings }, 'settings')
  await tx.done
}
