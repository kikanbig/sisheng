import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { EXPLAINERS, explainerById, explainerFor, type Explainer as ExplainerData } from '../data/explainers'
import { prefetch, speak, stopSpeech, unlockAudio } from '../lib/audio'
import { useStore } from '../store'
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
  const rows = EXPLAINERS.filter((item) => !needle || `${item.title} ${item.beats[0].hanzi}`.toLowerCase().includes(needle))
  return createPortal(
    <div className="explainer" role="dialog" aria-modal="true" aria-label="Разборы">
      <header className="explainer-top">
        <button type="button" className="lesson-close" onClick={onClose} aria-label="Закрыть список">
          ✕
        </button>
        <p className="eyebrow">разборы</p>
        <span className="fine">{EXPLAINERS.length}</span>
      </header>
      <div className="explain-list">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Найти разбор" aria-label="Найти разбор" />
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
        <p className="eyebrow">разбор</p>
        <span className="fine">
          {done ? data.beats.length : index + 1}/{data.beats.length}
        </span>
      </header>

      {done ? (
        <div className="explainer-done">
          <p className="eyebrow">шкала</p>
          <h2>{data.title}</h2>
          <ol>
            {data.beats.map((item) => (
              <li key={item.hanzi}>
                <b className="hanzi">{item.hanzi}</b>
                <span>{item.ru}</span>
              </li>
            ))}
          </ol>
          <button type="button" className="primary xl" onClick={close}>
            Понятно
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
