import { useEffect, useMemo, useRef, useState } from 'react'
import { LESSONS, isPunct, linePinyin, tokenPinyin, type CourseLesson, type CourseLine, type CourseWord } from '../data/course'
import { explainerFor } from '../data/explainers'
import { prefetch, speak, stopSpeech, unlockAudio } from '../lib/audio'
import { VOICES } from '../lib/voices'
import { useStore } from '../store'
import type { Speed } from '../types'
import { Pinyin } from './Pinyin'
import { Explainer, primeExplainer } from './Explainer'
import { ToneCoach } from './ToneCoach'

type Step =
  | { kind: 'teach'; word: CourseWord }
  | { kind: 'pick'; word: CourseWord; variant: 'ru' | 'listen' | 'hanzi'; options: CourseWord[]; again?: boolean }
  | { kind: 'grammar' }
  | { kind: 'line'; line: CourseLine }
  | { kind: 'build'; line: CourseLine; listen: boolean; extra: string[]; again?: boolean }
  | { kind: 'say'; word: CourseWord }
  | { kind: 'dialog' }

function shuffle<T>(list: T[]) {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

const words = (line: CourseLine) => line.tokens.filter((token) => !isPunct(token))

/** Сценарий урока: слова тройками, конструкция, фразы, голос, диалог. */
function plan(lesson: CourseLesson): Step[] {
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
  const builds = lesson.lines.filter((line) => words(line).length >= 3).slice(0, 5)
  // Сначала две фразы показываются с разбором, потом их же предстоит собрать.
  const shown = (builds.length >= 2 ? builds : lesson.lines).slice(0, 2)
  shown.forEach((line) => steps.push({ kind: 'line', line }))
  builds.forEach((line, index) => {
    const inLine = new Set(words(line))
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

export function Lesson({ lesson }: { lesson: CourseLesson }) {
  const store = useStore()
  const [steps, setSteps] = useState(() => plan(lesson))
  const [index, setIndex] = useState(0)
  const [solved, setSolved] = useState(false)
  const [right, setRight] = useState(0)
  const [asked, setAsked] = useState(0)
  const [done, setDone] = useState(false)
  const [explain, setExplain] = useState('')
  const step = steps[index]
  const voice = store.settings.voice
  const speed = store.settings.speed
  const partner = useMemo(() => {
    const female = voice.includes('Xiaoxiao') || voice.includes('Xiaoyi')
    return (female ? VOICES.find((item) => item.id.includes('Yunxi')) : VOICES[0])?.id ?? voice
  }, [voice])

  const say = (text: string, who = voice) => {
    unlockAudio()
    return speak(text, who, speed, 'vocab')
  }

  // Звук следующих шагов подгружается заранее, чтобы карточка говорила сразу.
  useEffect(() => {
    steps.slice(index, index + 4).forEach((item) => {
      if (item.kind === 'teach' || item.kind === 'pick' || item.kind === 'say') prefetch(item.word.hanzi, voice, speed)
      if (item.kind === 'line' || item.kind === 'build') prefetch(item.line.text, voice, speed)
    })
  }, [index, steps, voice, speed])

  useEffect(() => {
    if (!step) return
    if (step.kind === 'teach' || (step.kind === 'pick' && step.variant !== 'hanzi')) void say(step.word.hanzi)
    if (step.kind === 'line' || (step.kind === 'build' && step.listen)) void say(step.line.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index])

  useEffect(() => () => stopSpeech(), [])

  function answer(ok: boolean) {
    store.bump()
    setAsked((value) => value + 1)
    if (ok) setRight((value) => value + 1)
    else if ((step.kind === 'pick' || step.kind === 'build') && !step.again) {
      // Ошибка возвращается через несколько шагов — один раз и до разговорной части.
      const voiced = steps.findIndex((item, at) => at > index && (item.kind === 'say' || item.kind === 'dialog'))
      const at = Math.min(index + 4, voiced < 0 ? steps.length : voiced)
      const again: Step = step.kind === 'pick' ? { ...step, again: true, options: shuffle(step.options) } : { ...step, again: true }
      setSteps((current) => [...current.slice(0, at), again, ...current.slice(at)])
    }
    setSolved(true)
  }

  function forward() {
    // Нажатие — жест пользователя: им звук разрешается и для следующей карточки.
    unlockAudio()
    stopSpeech()
    if (index + 1 >= steps.length) {
      const score = asked ? Math.round((right / asked) * 100) : 100
      store.completeLesson(lesson.id, score)
      setDone(true)
      return
    }
    setSolved(false)
    setIndex(index + 1)
  }

  const close = () => {
    stopSpeech()
    store.closeLesson()
  }

  if (done) {
    const score = asked ? Math.round((right / asked) * 100) : 100
    const next = LESSONS.find((item) => item.n === lesson.n + 1)
    return (
      <div className="lesson">
        <div className="lesson-body">
          <div className="lesson-done">
            <p className="eyebrow">Урок {lesson.n} пройден</p>
            <h1>{score >= 90 ? 'Чистая работа' : score >= 70 ? 'Хороший урок' : 'Урок взят'}</h1>
            <div className="lesson-stats">
              <span>
                <b>{score}%</b>
                <small>точность</small>
              </span>
              <span>
                <b>{lesson.words.length}</b>
                <small>новых слов</small>
              </span>
              <span>
                <b>{lesson.lines.length + lesson.dialog.length}</b>
                <small>фраз</small>
              </span>
            </div>
            <p className="fine">Слова урока уже в карточках. Первый повтор придёт через десять минут, дальше интервалы растут сами.</p>
            <div className="lesson-words">
              {lesson.words.map((word) => (
                <button key={word.id} type="button" className="chip" onClick={() => void say(word.hanzi)}>
                  <b className="hanzi">{word.hanzi}</b>
                  <small>{word.ru}</small>
                </button>
              ))}
            </div>
          </div>
        </div>
        <footer className="lesson-foot">
          {next && (
            <button type="button" className="primary xl" onClick={() => store.openLesson(next.id)}>
              Следующий: {next.title}
            </button>
          )}
          <button type="button" className={next ? 'ghost' : 'primary xl'} onClick={close}>
            К пути
          </button>
        </footer>
      </div>
    )
  }

  if (!step) return null
  const quiz = step.kind === 'pick' || step.kind === 'build'

  return (
    <div className="lesson">
      <header className="lesson-top">
        <button type="button" className="lesson-close" onClick={close} aria-label="Закрыть урок">
          ✕
        </button>
        <div className="session-progress lesson-progress">
          <i style={{ width: `${(index / steps.length) * 100}%` }} />
        </div>
        <span className="fine">
          {index + 1}/{steps.length}
        </span>
      </header>

      <div className="lesson-body" key={index}>
        {step.kind === 'teach' && (
          <div className="teach">
            <p className="eyebrow">Новое слово</p>
            <button type="button" className="bare" onClick={() => void say(step.word.hanzi)} aria-label="Слушать слово">
              <span className={[...step.word.hanzi].length > 2 ? 'hanzi hanzi-lg' : 'hanzi hanzi-xl'}>{step.word.hanzi}</span>
            </button>
            <Pinyin text={step.word.pinyin} className="pinyin-lg" onSpeak={() => void say(step.word.hanzi)} />
            <p className="teach-ru">{step.word.ru}</p>
            <button type="button" className="text-btn" onClick={() => store.openPractice({ hanzi: step.word.hanzi, pinyin: step.word.pinyin, ru: step.word.ru })}>
              Написать по чертам
            </button>
            {explainerFor(step.word.hanzi) && (
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  const item = explainerFor(step.word.hanzi)
                  if (!item) return
                  primeExplainer(item.beats[0].example, voice, speed)
                  setExplain(item.id)
                }}
              >
                {explainerFor(step.word.hanzi)?.title}
              </button>
            )}
          </div>
        )}
        {explain && <Explainer id={explain} onClose={() => setExplain('')} />}

        {step.kind === 'pick' && <PickStep step={step} solved={solved} onAnswer={answer} onHear={() => void say(step.word.hanzi)} />}

        {step.kind === 'grammar' && (
          <div className="grammar">
            <p className="eyebrow">Как это устроено</p>
            <h2>{lesson.grammar.title}</h2>
            <p>{lesson.grammar.text}</p>
            <p className="hanzi grammar-pattern">{lesson.grammar.pattern}</p>
          </div>
        )}

        {step.kind === 'line' && (
          <div className="line-card">
            <p className="eyebrow">Фраза</p>
            <Breakdown line={step.line} onSay={(text) => void say(text)} />
            <p className="teach-ru">{step.line.ru}</p>
            <button type="button" className="ghost" onClick={() => void say(step.line.text)}>
              Слушать ещё раз
            </button>
          </div>
        )}

        {step.kind === 'build' && <BuildStep step={step} solved={solved} onAnswer={answer} onHear={() => void say(step.line.text)} />}

        {step.kind === 'say' && (
          <div className="say-step">
            <p className="eyebrow">Скажи вслух</p>
            <ToneCoach hanzi={step.word.hanzi} pinyin={step.word.pinyin} ru={step.word.ru} />
          </div>
        )}

        {step.kind === 'dialog' && <Dialog lesson={lesson} first={voice} second={partner} speed={speed} />}
      </div>

      <footer className="lesson-foot">
        {(!quiz || solved) && (
          <button type="button" className="primary xl" onClick={forward}>
            {index + 1 >= steps.length ? 'Закончить урок' : 'Дальше'}
          </button>
        )}
      </footer>
    </div>
  )
}

function Breakdown({ line, onSay }: { line: CourseLine; onSay: (text: string) => void }) {
  return (
    <div className="breakdown">
      {line.tokens.map((token, index) =>
        isPunct(token) ? (
          <span key={index} className="hanzi breakdown-mark">
            {token}
          </span>
        ) : (
          <button key={index} type="button" className="breakdown-word" onClick={() => onSay(token)}>
            <Pinyin text={tokenPinyin(line.tokens, index)} />
            <b className="hanzi">{token}</b>
          </button>
        ),
      )}
    </div>
  )
}

function PickStep({
  step,
  solved,
  onAnswer,
  onHear,
}: {
  step: Extract<Step, { kind: 'pick' }>
  solved: boolean
  onAnswer: (ok: boolean) => void
  onHear: () => void
}) {
  const [picked, setPicked] = useState<string | null>(null)
  const byRu = step.variant === 'ru'
  return (
    <div className="pick">
      <p className="eyebrow">{step.variant === 'ru' ? 'Что это значит?' : step.variant === 'listen' ? 'Что ты слышишь?' : 'Как это по-китайски?'}</p>
      {step.variant === 'ru' && (
        <button type="button" className="bare" onClick={onHear} aria-label="Слушать слово">
          <span className={[...step.word.hanzi].length > 2 ? 'hanzi hanzi-lg' : 'hanzi hanzi-xl'}>{step.word.hanzi}</span>
        </button>
      )}
      {step.variant === 'listen' && (
        <button type="button" className="listen-big" onClick={onHear} aria-label="Слушать ещё раз">
          <SpeakerIcon />
        </button>
      )}
      {step.variant === 'hanzi' && <p className="teach-ru pick-prompt">{step.word.ru}</p>}
      {solved && <Pinyin text={step.word.pinyin} className="pinyin-lg" onSpeak={onHear} />}
      <div className={byRu ? 'pick-options' : 'pick-options hanzi-options'}>
        {step.options.map((option) => {
          const correct = option.hanzi === step.word.hanzi
          const state = !solved ? '' : correct ? 'right' : picked === option.hanzi ? 'wrong' : 'dim'
          return (
            <button
              key={option.hanzi}
              type="button"
              className="ghost pick-option"
              data-state={state}
              disabled={solved}
              onClick={() => {
                setPicked(option.hanzi)
                onAnswer(correct)
                if (step.variant === 'hanzi' || !correct) onHear()
              }}
            >
              {byRu ? option.ru : <b className="hanzi">{option.hanzi}</b>}
              {!byRu && solved && <small>{option.ru}</small>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function BuildStep({
  step,
  solved,
  onAnswer,
  onHear,
}: {
  step: Extract<Step, { kind: 'build' }>
  solved: boolean
  onAnswer: (ok: boolean) => void
  onHear: () => void
}) {
  const target = useMemo(() => words(step.line), [step])
  const bank0 = useMemo(() => shuffle([...target, ...step.extra].map((word, key) => ({ word, key }))), [target, step])
  const [bank, setBank] = useState(bank0)
  const [line, setLine] = useState<typeof bank0>([])
  const [ok, setOk] = useState<boolean | null>(null)

  function check() {
    const good = line.map((chip) => chip.word).join('') === target.join('')
    setOk(good)
    onAnswer(good)
    onHear()
  }

  return (
    <div className="build">
      <p className="eyebrow">{step.listen ? 'Собери то, что слышишь' : 'Собери по-китайски'}</p>
      {step.listen ? (
        <button type="button" className="listen-big" onClick={onHear} aria-label="Слушать ещё раз">
          <SpeakerIcon />
        </button>
      ) : (
        <p className="teach-ru pick-prompt">{step.line.ru}</p>
      )}
      <div className="build-line" data-state={ok === null ? undefined : ok ? 'right' : 'wrong'}>
        {line.length === 0 && <span className="fine">Нажимай слова по порядку</span>}
        {line.map((chip) => (
          <button
            key={chip.key}
            type="button"
            className="ghost hanzi"
            disabled={solved}
            onClick={() => {
              setLine((current) => current.filter((item) => item.key !== chip.key))
              setBank((current) => [...current, chip])
            }}
          >
            {chip.word}
          </button>
        ))}
      </div>
      {!solved && (
        <div className="build-bank">
          {bank.map((chip) => (
            <button
              key={chip.key}
              type="button"
              className="ghost hanzi"
              onClick={() => {
                setBank((current) => current.filter((item) => item.key !== chip.key))
                setLine((current) => [...current, chip])
              }}
            >
              {chip.word}
            </button>
          ))}
        </div>
      )}
      {!solved && (
        <button type="button" className="primary" disabled={!line.length} onClick={check}>
          Проверить
        </button>
      )}
      {solved && (
        <div className="build-answer" data-state={ok ? 'right' : 'wrong'}>
          <b>{ok ? 'Верно' : 'Правильно так'}</b>
          <p className="hanzi">{step.line.text}</p>
          <Pinyin text={linePinyin(step.line)} onSpeak={onHear} />
          <small>{step.line.ru}</small>
        </div>
      )}
    </div>
  )
}

function Dialog({ lesson, first, second, speed }: { lesson: CourseLesson; first: string; second: string; speed: Speed }) {
  const voiceOf = (line: CourseLine) => (line.who === 'B' ? second : first)
  const [shown, setShown] = useState(1)
  const [now, setNow] = useState(-1)
  const [ru, setRu] = useState(false)
  const running = useRef(0)

  useEffect(() => {
    lesson.dialog.forEach((line) => prefetch(line.text, line.who === 'B' ? second : first, speed))
    return () => {
      running.current += 1
    }
  }, [lesson, first, second, speed])

  async function play(from: number, all: boolean) {
    unlockAudio()
    const mine = ++running.current
    for (let i = from; i < lesson.dialog.length; i += 1) {
      if (mine !== running.current) return
      const line = lesson.dialog[i]
      setShown((value) => Math.max(value, i + 1))
      setNow(i)
      await speak(line.text, voiceOf(line), speed, 'vocab')
      if (!all) break
      await new Promise((resolve) => setTimeout(resolve, 350))
    }
    if (mine === running.current) setNow(-1)
  }

  return (
    <div className="dialog">
      <p className="eyebrow">Диалог</p>
      <div className="dialog-lines">
        {lesson.dialog.slice(0, shown).map((line, index) => (
          <button key={index} type="button" className="bubble" data-who={line.who} data-now={now === index || undefined} onClick={() => void play(index, false)}>
            <Pinyin text={linePinyin(line)} />
            <b className="hanzi">{line.text}</b>
            {ru && <small>{line.ru}</small>}
          </button>
        ))}
      </div>
      <div className="dialog-tools">
        <button type="button" className="primary" onClick={() => void play(0, true)}>
          {shown < lesson.dialog.length ? 'Слушать диалог' : 'Слушать ещё раз'}
        </button>
        <button type="button" className={ru ? 'toggle on' : 'toggle'} onClick={() => setRu(!ru)}>
          Перевод
        </button>
      </div>
    </div>
  )
}

function SpeakerIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z" fill="currentColor" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}
