import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { explainerById, explainerFor, type Explainer as ExplainerData } from '../data/explainers'
import { prefetch, speak, stopSpeech, unlockAudio } from '../lib/audio'
import { useStore } from '../store'
import { Pinyin } from './Pinyin'

export function ExplainButton({ hanzi }: { hanzi: string }) {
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
          unlockAudio()
          stopSpeech()
          setOpen(true)
        }}
      >
        Разбор: чем заменить 我喜欢
      </button>
      {open && <Explainer id={item.id} onClose={() => setOpen(false)} />}
    </>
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
  const [paused, setPaused] = useState(false)
  const [done, setDone] = useState(false)
  const beat = data.beats[index]
  const voice = store.settings.voice
  const speed = store.settings.speed === 'brisk' ? 'clear' : store.settings.speed
  const timer = useRef(0)

  useEffect(() => {
    data.beats.forEach((item) => prefetch(item.example, voice, speed))
    return () => stopSpeech()
  }, [data, voice, speed])

  useEffect(() => {
    if (done || paused || !beat) return
    let live = true
    unlockAudio()
    void speak(beat.example, voice, speed).finally(() => {
      if (!live) return
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        if (index + 1 >= data.beats.length) setDone(true)
        else setIndex((value) => value + 1)
      }, 1100)
    })
    return () => {
      live = false
      window.clearTimeout(timer.current)
      stopSpeech()
    }
  }, [beat, done, paused, index, data.beats.length, voice, speed])

  function hear() {
    unlockAudio()
    void speak(beat.example, voice, speed)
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
          <button
            type="button"
            className="explainer-stage"
            onClick={() => setPaused((value) => !value)}
            aria-label={paused ? 'Продолжить разбор' : 'Пауза'}
          >
            <p className="fine explainer-lead">{index === 0 ? data.lead : beat.note}</p>
            <span key={beat.hanzi} className="explainer-hanzi hanzi">
              {beat.hanzi}
            </span>
            <Pinyin text={beat.pinyin} className="pinyin-lg explainer-pinyin" />
            <strong className="explainer-ru">{beat.ru}</strong>
            {beat.example.replace(/[。！？]/g, '') !== beat.hanzi && (
              <span className="explainer-example">
                <b className="hanzi">{beat.example}</b>
                <small>{beat.exampleRu}</small>
              </span>
            )}
            {beat.talk && <em>разговорно</em>}
            <span className="explainer-meter" aria-hidden="true">
              {data.beats.map((item) => (
                <i key={item.hanzi} data-on={item.strength <= beat.strength || undefined} />
              ))}
            </span>
            <small className="explainer-hint">{paused ? 'Пауза. Нажми, чтобы продолжить.' : 'Нажми, чтобы остановить.'}</small>
          </button>

          <footer className="explainer-foot">
            <button type="button" className="ghost" onClick={hear}>
              Слушать
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                stopSpeech()
                if (index + 1 >= data.beats.length) setDone(true)
                else {
                  setPaused(false)
                  setIndex((value) => value + 1)
                }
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
