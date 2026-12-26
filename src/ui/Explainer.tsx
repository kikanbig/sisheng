import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { EXPLAINERS, explainerById, explainerFor, type ExplainBeat, type Explainer as ExplainerData } from '../data/explainers'
import { prefetch, speak, stopSpeech, unlockAudio } from '../lib/audio'
import { EXPLAINER_TOPICS } from '../data/explainer-topics'
import { shuffle } from '../lib/lesson-plan'
import { explainWordId, useStore } from '../store'
import type { Speed } from '../types'
import { Pinyin } from './Pinyin'

let primed: { text: string; done: Promise<unknown> } | null = null

/** Звук первой фразы запускается в самом нажатии: иначе iPhone его не пустит. */
export function primeExplainer(text: string, voice: string, speed: Speed) {
  unlockAudio()
  stopSpeech()
  primed = { text, done: speak(text, voice, speed === 'brisk' ? 'clear' : speed) }
}

function takePrime(text: string) {
  const current = primed
  primed = null
  return current && current.text === text ? current.done : null
}

export function ExplainButton({ hanzi }: { hanzi: string }) {
  const store = useStore()
  const item = explainerFor(hanzi)
  const [open, setOpen] = useState(false)
  if (!item) return null
  return (
    <>
      <button
        type="button"
        className="ghost"
        onClick={(event) => {
          event.stopPropagation()
          primeExplainer(item.beats[0].example, store.settings.voice, store.settings.speed)
          setOpen(true)
        }}
      >
        {item.title}
      </button>
      {open && <Explainer id={item.id} onClose={() => setOpen(false)} />}
    </>
  )
}

export function ExplainerCatalog({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const store = useStore()
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const passed = (id: string) => Boolean(store.explained[id])
  // Открывается первая тема, в которой ещё есть что пройти.
  const [topic, setTopic] = useState(() => (EXPLAINER_TOPICS.find((row) => row.ids.some((id) => !store.explained[id])) ?? EXPLAINER_TOPICS[0]).id)
  const current = EXPLAINER_TOPICS.find((row) => row.id === topic) ?? EXPLAINER_TOPICS[0]
  const rows = needle
    ? EXPLAINERS.filter((item) => `${item.title} ${item.beats.map((beat) => `${beat.hanzi} ${beat.ru}`).join(' ')}`.toLowerCase().includes(needle))
    : current.ids.map((id) => explainerById(id)).filter((item): item is ExplainerData => Boolean(item))
  return createPortal(
    <div className="explainer" role="dialog" aria-modal="true" aria-label="Разборы">
      <header className="explainer-top">
        <button type="button" className="lesson-close" onClick={onClose} aria-label="Закрыть список">
          ✕
        </button>
        <p className="eyebrow">разборы</p>
        <span className="fine">
          {EXPLAINERS.filter((item) => passed(item.id)).length}/{EXPLAINERS.length}
        </span>
      </header>
      <div className="explain-list">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Найти по-русски или иероглифом" aria-label="Найти разбор" />
        {!needle && (
          <div className="topic-row">
            {EXPLAINER_TOPICS.map((row) => (
              <button key={row.id} type="button" className={row.id === topic ? 'toggle on' : 'toggle'} aria-pressed={row.id === topic} onClick={() => setTopic(row.id)}>
                {row.title}
                <small>
                  {row.ids.filter(passed).length}/{row.ids.length}
                </small>
              </button>
            ))}
          </div>
        )}
        {needle && rows.length === 0 && <p className="fine">Такого разбора нет. Попробуй другое слово.</p>}
        {rows.map((item) => (
          <button
            key={item.id}
            type="button"
            className="explain-row"
            onClick={() => {
              primeExplainer(item.beats[0].example, store.settings.voice, store.settings.speed)
              onOpen(item.id)
            }}
          >
            <b className="hanzi">{item.beats[0].hanzi}</b>
            <span>
              <b>{item.title}</b>
              <small>{item.lead}</small>
            </span>
            {passed(item.id) && <i aria-label="пройден">✓</i>}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  )
}

export function Explainer({ id, onClose }: { id: string; onClose: () => void }) {
  const data = explainerById(id)
  if (!data) return null
  return createPortal(<ExplainerSheet data={data} onClose={onClose} />, document.body)
}

function ExplainerSheet({ data, onClose }: { data: ExplainerData; onClose: () => void }) {
  const store = useStore()
  const [index, setIndex] = useState(0)
  const [done, setDone] = useState(false)
  const [quiz, setQuiz] = useState(0)
  const beat = data.beats[index]
  const voice = store.settings.voice
  const speed = store.settings.speed === 'brisk' ? 'clear' : store.settings.speed
  const timer = useRef(0)
  const live = useRef(true)

  useEffect(() => {
    live.current = true
    data.beats.forEach((item) => prefetch(item.example, voice, speed))
    return () => {
      live.current = false
      window.clearTimeout(timer.current)
      stopSpeech()
    }
  }, [data, voice, speed])

  function advance() {
    if (index + 1 >= data.beats.length) setDone(true)
    else setIndex((value) => value + 1)
  }

  function afterSpeech(playback: Promise<unknown>) {
    window.clearTimeout(timer.current)
    void playback.then((result) => {
      if (!live.current || result === 'cancelled') return
      timer.current = window.setTimeout(advance, 1100)
    })
  }

  useEffect(() => {
    if (done || !beat) return
    const already = takePrime(beat.example)
    const playback = already ?? speak(beat.example, voice, speed)
    afterSpeech(playback)
    return () => window.clearTimeout(timer.current)
    // advance depends on index; the beat is enough to restart the phrase.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beat, done, voice, speed])

  function hear() {
    unlockAudio()
    afterSpeech(speak(beat.example, voice, speed))
  }

  function close() {
    stopSpeech()
    onClose()
  }

  return (
    <div className="explainer" role="dialog" aria-modal="true" aria-label={data.title}>
      <header className="explainer-top">
        <button type="button" className="lesson-close" onClick={close} aria-label="Закрыть разбор">
          ✕
        </button>
        <p className="eyebrow">{quiz ? 'проверка' : 'разбор'}</p>
        <span className="fine">
          {quiz ? '' : `${done ? data.beats.length : index + 1}/${data.beats.length}`}
        </span>
      </header>

      {quiz ? (
        <ExplainerQuiz
          key={quiz}
          data={data}
          voice={voice}
          speed={speed}
          onClose={close}
          onRetry={() => {
            unlockAudio()
            setQuiz((value) => value + 1)
          }}
        />
      ) : done ? (
        <div className="explainer-done">
          <p className="eyebrow">шкала</p>
          <h2>{data.title}</h2>
          <ol>
            {data.beats.map((item, at) => {
              const kept = store.words.some((word) => word.id === explainWordId(data.id, at))
              return (
                <li key={item.hanzi}>
                  <button type="button" className="bare" onClick={() => void speak(item.example, voice, speed)} aria-label={`Слушать: ${item.example}`}>
                    <b className="hanzi">{item.hanzi}</b>
                    <span>{item.ru}</span>
                  </button>
                  {/* Конструкция с пропуском карточкой не станет: её не произнести отдельно. */}
                  {!item.hanzi.includes('…') && (
                    <button type="button" className={kept ? 'toggle on' : 'toggle'} aria-pressed={kept} onClick={() => store.toggleExplainCard(data.id, at, item)}>
                      {kept ? 'В карточках' : 'В карточки'}
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
          <button
            type="button"
            className="primary xl"
            onClick={() => {
              unlockAudio()
              stopSpeech()
              setQuiz(1)
            }}
          >
            Проверить себя
          </button>
          <button type="button" className="text-btn" onClick={close}>
            Закрыть без проверки
          </button>
        </div>
      ) : (
        <>
          <button type="button" className="explainer-stage" onClick={hear} aria-label={`Слушать: ${beat.example}`}>
            <p className="fine explainer-lead">{index === 0 ? data.lead : beat.note}</p>
            <span key={beat.hanzi} className="explainer-hanzi hanzi">
              {beat.hanzi}
            </span>
            <Pinyin text={beat.pinyin} className="pinyin-lg explainer-pinyin" />
            <strong className="explainer-ru">{beat.ru}</strong>
            {beat.example.replace(/[。！？]/g, '') !== beat.hanzi && (
              <span className="explainer-example">
                <b className="hanzi">{beat.example}</b>
                <Pinyin text={beat.examplePinyin} />
                <small>{beat.exampleRu}</small>
              </span>
            )}
            {beat.talk && <em>разговорно</em>}
            <span className="explainer-meter" aria-hidden="true">
              {data.beats.map((item) => (
                <i key={item.hanzi} data-on={item.strength <= beat.strength || undefined} />
              ))}
            </span>
            <small className="explainer-hint">Нажми на карточку, чтобы услышать ещё раз.</small>
          </button>

          <footer className="explainer-foot">
            <button type="button" className="ghost" onClick={hear}>
              Слушать
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                const next = data.beats[index + 1]
                if (!next) {
                  stopSpeech()
                  setDone(true)
                  return
                }
                primeExplainer(next.example, voice, speed)
                setIndex((value) => value + 1)
              }}
            >
              {index + 1 >= data.beats.length ? 'Шкала' : 'Дальше'}
            </button>
          </footer>
        </>
      )}
    </div>
  )
}

type Question = { beat: ExplainBeat; kind: 'listen' | 'say'; options: ExplainBeat[]; again?: boolean }

/** Разбор засчитан, когда с первого раза верны хотя бы три ответа из четырёх. */
const PASS = 75

/** Четыре вопроса по примерам разбора: два на слух, два с русского. Ошибка возвращается один раз. */
function ExplainerQuiz({ data, voice, speed, onClose, onRetry }: { data: ExplainerData; voice: string; speed: Speed; onClose: () => void; onRetry: () => void }) {
  const store = useStore()
  const [list, setList] = useState<Question[]>(() =>
    shuffle(data.beats)
      .slice(0, 4)
      .map((beat, at) => ({
        beat,
        kind: at % 2 ? 'say' : 'listen',
        options: shuffle([beat, ...shuffle(data.beats.filter((item) => item !== beat)).slice(0, 2)]),
      })),
  )
  const [index, setIndex] = useState(0)
  const [picked, setPicked] = useState<ExplainBeat | null>(null)
  const [right, setRight] = useState(0)
  const question = list[index]
  const say = (text: string) => void speak(text, voice, speed)

  // Первый вопрос на слух звучит сразу; следующие запускает само нажатие «Дальше».
  useEffect(() => {
    if (list[0].kind === 'listen') say(list[0].beat.example)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const total = list.filter((item) => !item.again).length
  const score = Math.round((right / total) * 100)

  function pick(option: ExplainBeat) {
    if (picked) return
    const ok = option === question.beat
    setPicked(option)
    store.bump()
    if (ok && !question.again) setRight((value) => value + 1)
    if (!ok && !question.again) setList((current) => [...current, { ...question, again: true, options: shuffle(question.options) }])
    unlockAudio()
    say(question.beat.example)
  }

  function forward() {
    unlockAudio()
    stopSpeech()
    const next = list[index + 1]
    if (!next) {
      if (score >= PASS) store.passExplainer(data.id, score)
    } else if (next.kind === 'listen') say(next.beat.example)
    setPicked(null)
    setIndex(index + 1)
  }

  if (!question) {
    const ok = score >= PASS
    return (
      <div className="explainer-done quiz-end">
        <p className="eyebrow">{ok ? 'разбор пройден' : 'почти'}</p>
        <h2>{score === 100 ? 'Всё верно' : `Верно с первого раза: ${right} из ${total}`}</h2>
        <p className="fine">
          {ok ? 'Разбор отмечен в списке. Фразы, отложенные в карточки, придут на повторение вместе со словами уроков.' : 'Разбор засчитывается, когда верны хотя бы три ответа из четырёх.'}
        </p>
        <button type="button" className="primary xl" onClick={ok ? onClose : onRetry}>
          {ok ? 'Готово' : 'Проверить ещё раз'}
        </button>
        {!ok && (
          <button type="button" className="text-btn" onClick={onClose}>
            Закрыть
          </button>
        )}
      </div>
    )
  }

  return (
    <>
      <div className="explainer-quiz" key={index}>
        <p className="eyebrow">{question.kind === 'listen' ? 'Что ты слышишь?' : 'Как это по-китайски?'}</p>
        {question.kind === 'listen' ? (
          <button type="button" className="listen-orb small" onClick={() => say(question.beat.example)} aria-label="Слушать ещё раз">
            <span>听</span>
          </button>
        ) : (
          <p className="teach-ru pick-prompt">{question.beat.exampleRu}</p>
        )}
        <div className="pick-options">
          {question.options.map((option) => {
            const state = !picked ? '' : option === question.beat ? 'right' : picked === option ? 'wrong' : 'dim'
            return (
              <button key={option.hanzi} type="button" className="ghost pick-option" data-state={state} disabled={Boolean(picked)} onClick={() => pick(option)}>
                {question.kind === 'say' || picked ? <b className="hanzi">{option.example}</b> : null}
                {picked && <Pinyin text={option.examplePinyin} />}
                {question.kind === 'listen' || picked ? <span>{option.exampleRu}</span> : null}
              </button>
            )
          })}
        </div>
      </div>
      <footer className="lesson-foot">
        {picked && (
          <button type="button" className="primary xl" onClick={forward}>
            {index + 1 >= list.length ? 'Закончить' : 'Дальше'}
          </button>
        )}
      </footer>
    </>
  )
}
