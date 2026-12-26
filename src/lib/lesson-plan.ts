import { LESSONS, isPunct, type CourseLesson, type CourseLine, type CourseWord } from '../data/course.ts'
import type { Mode } from '../types'

export type Step =
  | { kind: 'teach'; word: CourseWord }
  | { kind: 'pick'; word: CourseWord; variant: 'ru' | 'listen' | 'hanzi'; options: CourseWord[]; again?: boolean }
  | { kind: 'grammar' }
  | { kind: 'line'; line: CourseLine }
  | { kind: 'build'; line: CourseLine; listen: boolean; extra: string[]; again?: boolean }
  | { kind: 'say'; word: CourseWord }
  | { kind: 'dialog' }

export function shuffle<T>(list: T[]) {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export const lineWords = (line: CourseLine) => line.tokens.filter((token) => !isPunct(token))

/** Сценарий урока: слова тройками, конструкция, фразы, голос, диалог. */
export function plan(lesson: CourseLesson): Step[] {
  const earlier = LESSONS.filter((item) => item.n < lesson.n).flatMap((item) => item.words)
  const pool = [...lesson.words, ...earlier.slice(-24)]
  const optionsFor = (word: CourseWord) => {
    const others = shuffle(pool.filter((item) => item.hanzi !== word.hanzi && item.ru !== word.ru && item.pinyin !== word.pinyin)).slice(0, 3)
    return shuffle([word, ...others])
  }
  const steps: Step[] = []
  const variants: ('ru' | 'listen' | 'hanzi')[] = ['ru', 'listen', 'hanzi']
  for (let at = 0; at < lesson.words.length; at += 3) {
    const group = lesson.words.slice(at, at + 3)
    group.forEach((word) => steps.push({ kind: 'teach', word }))
    shuffle(group).forEach((word, index) => steps.push({ kind: 'pick', word, variant: variants[(at + index) % 3], options: optionsFor(word) }))
  }
  steps.push({ kind: 'grammar' })
  const builds = lesson.lines.filter((line) => lineWords(line).length >= 3).slice(0, 5)
  // Сначала две фразы показываются с разбором, потом их же предстоит собрать.
  const shown = (builds.length >= 2 ? builds : lesson.lines).slice(0, 2)
  shown.forEach((line) => steps.push({ kind: 'line', line }))
  builds.forEach((line, index) => {
    const inLine = new Set(lineWords(line))
    const extra = shuffle(lesson.words.filter((word) => !inLine.has(word.hanzi) && [...word.hanzi].length <= 2)).slice(0, 2).map((word) => word.hanzi)
    steps.push({ kind: 'build', line, listen: index % 2 === 1, extra })
  })
  const speakable = lesson.words.filter((word) => {
    const count = word.pinyin.split(/\s+/).length
    return count >= 1 && count <= 2
  })
  const two = speakable.filter((word) => word.pinyin.split(/\s+/).length === 2)
  const pick = two.slice(0, 2)
  for (const word of speakable) if (pick.length < 3 && !pick.includes(word)) pick.push(word)
  pick.forEach((word) => steps.push({ kind: 'say', word }))
  if (lesson.dialog.length) steps.push({ kind: 'dialog' })
  return steps
}

/** На каком слове и в каком навыке ученик ошибся в уроке. */
export type LessonMiss = { hanzi: string; mode: Mode }

/** Какой навык проверяет вопрос урока. */
export const PICK_MODE: Record<'ru' | 'listen' | 'hanzi', Mode> = { ru: 'read', listen: 'listen', hanzi: 'recall' }

/** Место, на котором урок закрыли. */
export type LessonDraft = {
  version: string
  steps: Step[]
  index: number
  right: number
  asked: number
  missed: LessonMiss[]
}
