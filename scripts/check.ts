import { readFileSync } from 'node:fs'
import { builtinWords } from '../src/data/catalog.ts'
import { applyTone, normalizePinyin, toneOf } from '../src/lib/pinyin.ts'
import { DAILY_CAP, DAY, buildDaily, buildQueue, cardId, freshCard, reviewCard } from '../src/lib/srs.ts'
import { EXPLAINER_TOPICS } from '../src/data/explainer-topics.ts'
import type { Grade, Mode, SrsCard, Word } from '../src/types.ts'
import { pinyin as autoPinyin } from 'pinyin-pro'
import { LESSONS, isPunct, linePinyin } from '../src/data/course.ts'
import { curated } from '../src/data/hsk23.ts'
import { EXPLAINERS } from '../src/data/explainers.ts'

const hsk = builtinWords.filter((word) => word.listId === 'hsk1')
const phrases = builtinWords.filter((word) => /^hskp\d$/.test(word.listId))
const tones = builtinWords.filter((word) => word.kind === 'tone')
const ids = new Set(builtinWords.map((word) => word.id))

if (hsk.length !== 150) throw new Error(`HSK1 ${hsk.length}, expected 150`)
if (builtinWords.some((word) => word.listId.startsWith('lesson'))) throw new Error('списки учебника должны быть убраны')
for (const level of [1, 2, 3]) {
  const deck = phrases.filter((word) => word.listId === `hskp${level}`)
  if (deck.length < 60) throw new Error(`фраз HSK ${level}: ${deck.length}`)
}
if (ids.size !== builtinWords.length) throw new Error('duplicate ids')
if (tones.length < 40) throw new Error('tone deck too small')

for (const word of builtinWords) {
  if (!word.hanzi || !word.pinyin || !word.ru) throw new Error(`empty ${word.id}`)
  for (const syllable of word.pinyin.split(/\s+/)) {
    const tone = toneOf(syllable)
    if (tone < 1 || tone > 5) throw new Error(`tone ${word.id} ${syllable}`)
  }
  const phrase = word.pos?.startsWith('фраза') ?? false
  if (/^hskp\d$/.test(word.listId) !== phrase) throw new Error(`phrase pos ${word.id}`)
  if (word.kind === 'vocab' && !phrase && !word.example?.hanzi) throw new Error(`example ${word.id}`)
  if (word.example?.pinyin) {
    for (const syllable of word.example.pinyin.replace(/[!.?！？。,，]/g, '').split(/\s+/).filter(Boolean)) {
      if (!/\p{Script=Latin}/u.test(syllable)) throw new Error(`example py ${word.id} ${syllable}`)
    }
  }
}

// Курс: каждое слово строки должно быть уже пройдено, каждое новое слово — прозвучать в уроке.
{
  const known = new Set<string>()
  const seen = new Set<string>()
  let lines = 0
  for (const lesson of LESSONS) {
    if (lesson.words.length < 7 || lesson.words.length > 12) throw new Error(`course ${lesson.id}: ${lesson.words.length} words`)
    for (const word of lesson.words) {
      if (seen.has(word.hanzi)) throw new Error(`course duplicate ${word.hanzi} in ${lesson.id}`)
      seen.add(word.hanzi)
      known.add(word.hanzi)
      const count = [...word.hanzi].length
      const parts = word.pinyin.split(/\s+/)
      const erhua = word.hanzi.endsWith('儿') && count > 1 ? 1 : 0
      if (parts.length !== count - erhua) throw new Error(`course syllables ${word.hanzi} ${word.pinyin}`)
      if (process.env.VERBOSE) {
        const auto = autoPinyin(word.hanzi, { toneSandhi: false }).toLowerCase()
        const mine = word.pinyin.toLowerCase()
        if (auto.replace(/\s+/g, '') !== mine.replace(/\s+/g, '')) console.log(`pinyin? ${lesson.id} ${word.hanzi}: ${word.pinyin} / авто ${auto}`)
      }
    }
    const all = [...lesson.lines, ...lesson.dialog]
    for (const line of all) {
      lines += 1
      if (!line.ru) throw new Error(`course ru ${lesson.id} ${line.text}`)
      for (const token of line.tokens) {
        if (!isPunct(token) && !known.has(token)) throw new Error(`course ${lesson.id}: «${token}» ещё не пройдено (${line.text})`)
      }
      if (!linePinyin(line)) throw new Error(`course pinyin ${lesson.id} ${line.text}`)
    }
    for (const word of lesson.words) {
      if (!all.some((line) => line.tokens.some((token) => token.includes(word.hanzi)))) throw new Error(`course ${lesson.id}: «${word.hanzi}» не звучит в уроке`)
    }
    if (lesson.lines.length < 4) throw new Error(`course ${lesson.id}: мало фраз`)
  }
  console.log(`course ok lessons=${LESSONS.length} words=${seen.size} lines=${lines}`)
}

const samples = [
  ['ni3 hao3', 'nǐ hǎo'],
  ['nv3 er2', 'nǚ ér'],
  ['yi1', 'yī'],
  ['bu4', 'bù'],
  ['ma1', 'mā'],
  ['ma3', 'mǎ'],
  ['ma4', 'mà'],
  ['lü4', 'lǜ'],
  ['nü3', 'nǚ'],
]
for (const [input, expected] of samples) {
  const got = normalizePinyin(input)
  if (got !== expected) throw new Error(`pinyin ${input} → ${got}, want ${expected}`)
}
if (applyTone('hao', 3) !== 'hǎo') throw new Error('hao3')
if (toneOf('nǎr') !== 3) throw new Error('nar')
if (toneOf('ge') !== 5) throw new Error('neutral')

let card = freshCard('hsk:爱', 'read')
card = reviewCard(card, 'good', 0)
if (card.state !== 'learning' || card.due !== 10 * 60_000) throw new Error('first good')
card = reviewCard(card, 'good', card.due)
if (card.state !== 'review' || card.interval !== 1) throw new Error('graduate')
card = reviewCard(card, 'again', card.due)
if (card.state !== 'learning') throw new Error('lapse')

{
  // Знакомство одно на все навыки: слово, которое уже было в «Чтении», в «Слухе» сразу проверяется.
  const word = hsk[0]
  const seen = reviewCard(freshCard(word.id, 'read'), 'good', 0)
  const cards = new Map([[seen.id, seen]])
  const listen = buildQueue({ words: [word], cards, mode: 'listen', listIds: [word.listId], newBudget: 5 })
  if (listen.items.some((item) => item.teach)) throw new Error('знакомство повторилось в другом навыке')
  const fresh = buildQueue({ words: [word], cards: new Map(), mode: 'listen', listIds: [word.listId], newBudget: 5 })
  if (!fresh.items.some((item) => item.teach)) throw new Error('новое слово без знакомства')
}

{
  // Интервалы: лёгкое слово уходит быстрее трудного, забытое не начинает с нуля, прогон заранее ничего не сдвигает.
  const start = new Date(2026, 0, 5, 20).getTime()
  const run = (grades: Grade[]) => {
    let row = freshCard('проба', 'read')
    let now = start
    const gaps: number[] = []
    for (const grade of grades) {
      row = reviewCard(row, grade, now)
      if (row.state === 'review') gaps.push(row.interval)
      now = Math.max(now, row.due)
    }
    return { row, gaps, now }
  }
  const easy = run(Array<Grade>(8).fill('good'))
  if (easy.gaps.some((gap, index) => index > 0 && gap <= easy.gaps[index - 1])) throw new Error(`интервалы не растут: ${easy.gaps}`)
  const slipped = run(['good', 'good', 'good', 'good', 'good', 'again', 'good', 'good', 'good', 'again', 'good', 'good', 'good', 'good', 'good'])
  if (slipped.row.interval >= easy.row.interval) throw new Error('трудное слово растёт не медленнее лёгкого')

  const old: SrsCard = { ...freshCard('старое', 'read'), state: 'review', interval: 40, reps: 9, due: start }
  let back = reviewCard(old, 'again', start)
  back = reviewCard(back, 'again', back.due)
  back = reviewCard(back, 'good', back.due)
  back = reviewCard(back, 'good', back.due)
  if (back.interval !== 10 || back.kept !== undefined) throw new Error(`забытое слово вернулось с интервалом ${back.interval}`)

  let early: SrsCard = { ...old, due: start + 30 * DAY }
  for (let i = 0; i < 5; i += 1) early = reviewCard(early, 'good', start + i * 60_000)
  if (early.interval !== 40 || early.due !== start + 30 * DAY) throw new Error('прогон заранее сдвинул интервал')
  const half = reviewCard({ ...old, due: start + DAY }, 'good', start)
  if (half.interval <= 40 || half.due <= start + DAY) throw new Error('почти созревший повтор не засчитан')

  const evening = reviewCard({ ...freshCard('утро', 'read'), state: 'learning', step: 1, due: start }, 'good', start)
  if (evening.due !== new Date(2026, 0, 6, 4).getTime()) throw new Error('завтрашний повтор должен быть готов с утра')
  if (reviewCard(freshCard('знаю', 'read'), 'easy', start).interval < 4) throw new Error('«Уже знаю» не отодвигает слово')
}

{
  // Общее повторение: слово один раз в день и в одном навыке, большой долг делится на подходы.
  const now = new Date(2026, 0, 5, 12).getTime()
  const words = hsk.slice(0, 60)
  const listIds = ['hsk1']
  const cards = new Map<string, SrsCard>()
  const put = (word: Word, mode: Mode, patch: Partial<SrsCard>) =>
    cards.set(cardId(word.id, mode), { ...freshCard(word.id, mode), state: 'review', interval: 3, due: now - DAY, ...patch })
  for (const word of words.slice(0, 40)) for (const mode of ['read', 'listen', 'recall'] as Mode[]) put(word, mode, {})
  const day = () => buildDaily({ words, cards, listIds, budget: () => 5, now })
  const first = day()
  if (first.due !== 40) throw new Error(`к повторению ${first.due}, ждали 40 слов`)
  const old = first.items.filter((item) => !item.teach && cards.has(cardId(item.word.id, item.mode!)))
  if (old.length !== DAILY_CAP) throw new Error(`в подходе ${old.length}`)
  if (new Set(old.map((item) => item.word.id)).size !== old.length) throw new Error('слово повторилось в одном подходе')
  if (first.fresh !== 5 || first.items.filter((item) => item.teach).length !== 5) throw new Error('новые слова вне дневного запаса')
  for (let round = 0; round < 2; round += 1) {
    for (const item of day().items) {
      if (item.teach) continue
      const id = cardId(item.word.id, item.mode!)
      cards.set(id, reviewCard(cards.get(id) ?? freshCard(item.word.id, item.mode!), 'good', now))
    }
  }
  if (day().due !== 0) throw new Error('после повторения слово пришло ещё раз в тот же день')

  const [word, other] = words.slice(50)
  cards.clear()
  put(word, 'read', { last: now - 60_000, state: 'learning', step: 0 })
  put(word, 'listen', {})
  put(other, 'listen', { interval: 9, due: now + 9 * DAY })
  const next = buildDaily({ words: [word, other], cards, listIds, budget: () => 5, now })
  if (next.items[0].mode !== 'read') throw new Error('забытая сегодня карточка должна вернуться сама')
  if (next.grow !== 1 || next.items[1].mode !== 'recall') throw new Error('знакомое слово не открыло следующий навык')
}

const hskRows = JSON.parse(readFileSync(new URL('../src/data/hsk-levels.json', import.meta.url), 'utf8')) as [string, string, string, number][]
if (hskRows.length < 4800) throw new Error(`hsk rows ${hskRows.length}`)
const levels = new Set(hskRows.map((row) => row[3]))
for (const level of [2, 3, 4, 5, 6]) if (!levels.has(level)) throw new Error(`missing hsk ${level}`)
for (const [hanzi, pinyin, ru] of hskRows) {
  if (!hanzi || !pinyin || !ru) throw new Error(`empty hsk row ${hanzi}`)
  for (const syllable of pinyin.split(/\s+/)) {
    const tone = toneOf(syllable)
    if (tone < 1 || tone > 5) throw new Error(`hsk tone ${hanzi} ${syllable}`)
  }
}

// Пиньинь: слог на каждый иероглиф, эризация (nǎr, yì diǎnr) сливает два иероглифа в один слог.
const NEUTRAL_OK = new Set(['一', '不'])
const misread: string[] = []
function checkReading(where: string, hanzi: string, pinyin: string) {
  const chars = [...hanzi].filter((char) => /\p{Script=Han}/u.test(char))
  const parts = pinyin.replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean)
  const erhua = parts.filter((part) => /r$/i.test(part) && !/^[eēéěè]r$/i.test(part)).length
  if (parts.length + erhua !== chars.length) {
    misread.push(`${where}: ${hanzi} / ${pinyin}`)
    return
  }
  for (const part of parts) {
    const tone = toneOf(part)
    if (tone < 1 || tone > 5) throw new Error(`тон ${where}: ${part}`)
  }
  if (!process.env.VERBOSE || erhua) return
  const auto = autoPinyin(chars.join(''), { toneSandhi: false, type: 'array' })
  parts.forEach((part, index) => {
    const mine = part.toLowerCase()
    const theirs = String(auto[index] ?? '').toLowerCase()
    if (mine === theirs || toneOf(mine) === 5 || NEUTRAL_OK.has(chars[index])) return
    console.log(`пиньинь? ${where} ${hanzi}: ${chars[index]} ${mine} / авто ${theirs}`)
  })
}

for (const level of [2, 3]) {
  const source = hskRows.filter((row) => row[3] === level)
  const rows = curated[level]
  if (rows.length !== source.length) throw new Error(`HSK ${level}: ${rows.length} слов, в списке ${source.length}`)
  rows.forEach((row, index) => {
    if (row.hanzi !== source[index][0]) throw new Error(`HSK ${level} строка ${index}: ${row.hanzi}, в списке ${source[index][0]}`)
    if (!row.pinyin || !row.ru || !row.pos || !row.example.hanzi || !row.example.pinyin || !row.example.ru) throw new Error(`HSK ${level} пусто: ${row.hanzi}`)
    if (!row.example.hanzi.includes(row.hanzi) && !['帮忙', '越'].includes(row.hanzi)) throw new Error(`HSK ${level}: в примере нет слова ${row.hanzi}`)
    checkReading(`hsk${level}`, row.hanzi, row.pinyin)
    checkReading(`hsk${level} пример`, row.example.hanzi, row.example.pinyin)
  })
}
for (const word of hsk) {
  checkReading('hsk1', word.hanzi, word.pinyin)
  if (word.example) checkReading('hsk1 пример', word.example.hanzi, word.example.pinyin)
}
for (const word of phrases) checkReading(word.listId, word.hanzi, word.pinyin)
if (misread.length) throw new Error(`слоги не сходятся с иероглифами:\n${misread.join('\n')}`)

if (process.env.VERBOSE) {
  // Какие иероглифы фраз и примеров выходят за словарь своего уровня.
  const known = new Set<string>()
  for (const word of hsk) for (const char of word.hanzi) known.add(char)
  const report = (level: number, texts: string[]) => {
    const beyond = new Map<string, number>()
    for (const text of texts) for (const char of text) if (/\p{Script=Han}/u.test(char) && !known.has(char)) beyond.set(char, (beyond.get(char) ?? 0) + 1)
    console.log(`вне словаря HSK ${level}: ${[...beyond.keys()].join('')}`)
  }
  report(1, phrases.filter((word) => word.listId === 'hskp1').map((word) => word.hanzi))
  for (const level of [2, 3]) {
    for (const row of curated[level]) for (const char of row.hanzi) known.add(char)
    report(level, [...curated[level].map((row) => row.example.hanzi), ...phrases.filter((word) => word.listId === `hskp${level}`).map((word) => word.hanzi)])
  }
}

if (EXPLAINERS.length !== 101) throw new Error(`разборов ${EXPLAINERS.length}, нужно 101`)
const explainIds = new Set<string>()
for (const item of EXPLAINERS) {
  if (explainIds.has(item.id)) throw new Error(`повтор разбора ${item.id}`)
  explainIds.add(item.id)
  if (!item.title || !item.lead || item.keys.length === 0 || item.beats.length < 4) throw new Error(`пустой разбор ${item.id}`)
  for (const beat of item.beats) {
    if (!beat.hanzi || !beat.pinyin || !beat.ru || !beat.example || !beat.examplePinyin || !beat.exampleRu || !beat.note) {
      throw new Error(`пустая строка ${item.id}`)
    }
    checkReading(item.id, beat.hanzi, beat.pinyin)
    checkReading(`${item.id} пример`, beat.example, beat.examplePinyin)
  }
}
{
  const placed = EXPLAINER_TOPICS.flatMap((topic) => topic.ids)
  for (const id of placed) if (!explainIds.has(id)) throw new Error(`в темах нет разбора ${id}`)
  if (new Set(placed).size !== placed.length || placed.length !== EXPLAINERS.length) throw new Error(`по темам разложено ${placed.length} разборов`)
  // Проверка спрашивает по примерам: одинаковые переводы сделали бы вопрос нечестным.
  for (const item of EXPLAINERS) {
    for (const key of ['example', 'exampleRu', 'hanzi'] as const) {
      if (new Set(item.beats.map((beat) => beat[key])).size !== item.beats.length) throw new Error(`повтор ${key} в разборе ${item.id}`)
    }
  }
}
if (misread.length) throw new Error(`пиньинь разборов:\n${misread.join('\n')}`)

console.log(`ok hsk1=${hsk.length} hsk2=${curated[2].length} hsk3=${curated[3].length} phrases=${phrases.length} tones=${tones.length} hsk2to6=${hskRows.length} explainers=${EXPLAINERS.length}`)
