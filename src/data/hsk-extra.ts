import type { Word, WordList } from '../types'
import rows from './hsk-levels.json'
import { curated } from './hsk23.ts'

type Row = [string, string, string, number]

const LEVELS = [2, 3, 4, 5, 6]

const ABOUT: Record<number, string> = {
  2: '150 слов второго уровня: с примером и разбором',
  3: '299 слов третьего уровня: с примером и разбором',
  6: '2500 слов шестого уровня. Русский — из открытого списка HSK',
}

export const extraLists: WordList[] = LEVELS.map((level) => ({
  id: `hsk${level}`,
  name: `HSK ${level}`,
  description: ABOUT[level] ?? `Слова, которые добавляются на уровне HSK ${level}`,
  builtin: true,
  createdAt: 0,
}))

/** Меняется, когда слова уровней нужно записать в базу заново. */
export const EXTRA_SEED = 'hsk3-curated-v1'

export function extraWords(): Word[] {
  const seen: Record<number, number> = {}
  return (rows as Row[]).map((row, index) => {
    const [hanzi, pinyin, ru, level] = row
    const place = seen[level] ?? 0
    seen[level] = place + 1
    const word: Word = {
      id: `hsk${level}:${String(index).padStart(4, '0')}:${hanzi}`,
      listId: `hsk${level}`,
      hanzi,
      pinyin,
      ru,
      kind: 'vocab' as const,
    }
    // Уровни 2 и 3 выверены вручную: строка списка стоит на месте строки исходного файла.
    const better = curated[level]?.[place]
    if (better && better.hanzi === hanzi) {
      word.pinyin = better.pinyin
      word.ru = better.ru
      word.pos = better.pos
      word.example = better.example
      if (better.note) word.note = better.note
    }
    return word
  })
}
