import { MORE } from './explainers-more.ts'

export type ExplainBeat = {
  hanzi: string
  pinyin: string
  ru: string
  example: string
  examplePinyin: string
  exampleRu: string
  note: string
  /** 1 спокойно … 6 сильно. Разговорные стоят в конце шкалы. */
  strength: number
  talk?: boolean
}

export type Explainer = {
  id: string
  title: string
  lead: string
  keys: string[]
  beats: ExplainBeat[]
}

export const EXPLAINERS: Explainer[] = [
  {
    id: 'xihuan',
    title: 'Чем заменить 我喜欢',
    keys: ['喜欢'],
    lead: '喜欢 — обычное «нравится». Дальше чувство сильнее, а последние фразы звучат разговорно.',
    beats: [
      {
        hanzi: '我喜欢',
        pinyin: 'wǒ xǐ huan',
        ru: 'Мне нравится',
        example: '我喜欢喝茶。',
        examplePinyin: 'wǒ xǐ huan hē chá',
        exampleRu: 'Мне нравится пить чай.',
        note: 'Так говорят каждый день, без нажима.',
        strength: 1,
      },
      {
        hanzi: '我很喜欢',
        pinyin: 'wǒ hěn xǐ huan',
        ru: 'Мне очень нравится',
        example: '我很喜欢这个地方。',
        examplePinyin: 'wǒ hěn xǐ huan zhè ge dì fang',
        exampleRu: 'Мне очень нравится это место.',
        note: '很 усиливает чувство. Это всё ещё обычная речь.',
        strength: 2,
      },
      {
        hanzi: '我超爱',
        pinyin: 'wǒ chāo ài',
        ru: 'Я это обожаю',
        example: '我超爱这首歌。',
        examplePinyin: 'wǒ chāo ài zhè shǒu gē',
        exampleRu: 'Я обожаю эту песню.',
        note: '超爱 звучит живо и сильнее, чем 喜欢.',
        strength: 3,
      },
      {
        hanzi: '我是这部电影的粉丝',
        pinyin: 'wǒ shì zhè bù diàn yǐng de fěn sī',
        ru: 'Я фанат этого фильма',
        example: '我是这部电影的粉丝。',
        examplePinyin: 'wǒ shì zhè bù diàn yǐng de fěn sī',
        exampleRu: 'Я фанат этого фильма.',
        note: '粉丝 — про человека, группу, фильм или игру.',
        strength: 4,
      },
      {
        hanzi: '我对这个游戏上头了',
        pinyin: 'wǒ duì zhè ge yóu xì shàng tóu le',
        ru: 'Я без ума от этой игры',
        example: '我对这个游戏上头了。',
        examplePinyin: 'wǒ duì zhè ge yóu xì shàng tóu le',
        exampleRu: 'Я без ума от этой игры.',
        note: '上头了 — разговорное «затянуло, не оторваться».',
        strength: 5,
        talk: true,
      },
      {
        hanzi: '我很吃这一套',
        pinyin: 'wǒ hěn chī zhè yí tào',
        ru: 'Мне это очень заходит',
        example: '我很吃这一套。',
        examplePinyin: 'wǒ hěn chī zhè yí tào',
        exampleRu: 'Мне это очень заходит.',
        note: '吃这一套 — про стиль, шутку или подход. Это не про еду.',
        strength: 6,
        talk: true,
      },
    ],
  },
]

const EXTRA: Explainer[] = MORE.map((item) => ({
  id: item.id,
  title: item.title,
  lead: item.lead,
  keys: item.keys,
  beats: item.beats.map(([hanzi, pinyin, ru, example, examplePinyin, exampleRu, note, strength, talk]) => ({
    hanzi,
    pinyin,
    ru,
    example,
    examplePinyin,
    exampleRu,
    note,
    strength,
    talk,
  })),
}))

EXPLAINERS.push(...EXTRA)

export function explainerById(id: string) {
  return EXPLAINERS.find((item) => item.id === id)
}

/** Разбор показывается у слова и у фразы. Если подходит несколько, берётся самый длинный ключ. */
export function explainerFor(hanzi: string) {
  let best: Explainer | undefined
  let bestLen = 0
  for (const item of EXPLAINERS) {
    for (const key of item.keys) {
      if (key.length > bestLen && hanzi.includes(key)) {
        best = item
        bestLen = key.length
      }
    }
  }
  return best
}
