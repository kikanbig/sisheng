import { useEffect, useMemo, useState } from 'react'
import { COURSE_LIST_ID, LESSONS, STAGES } from '../data/course'
import { EXPLAINERS } from '../data/explainers'
import { prefetch, unlockAudio } from '../lib/audio'
import { dayWord, todayKey } from '../lib/srs'
import { useStore } from '../store'
import type { Mode } from '../types'
import { Explainer, ExplainerCatalog } from './Explainer'
import { Ring } from './Ring'

const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']
const REVIEW: { id: Mode; label: string }[] = [
  { id: 'read', label: 'Чтение' },
  { id: 'listen', label: 'Слух' },
  { id: 'recall', label: 'С русского' },
]
const DECKS = [1, 2, 3].map((level) => ({
  level,
  kinds: [
    { id: `hsk${level}`, label: 'Слова' },
    { id: `hskp${level}`, label: 'Фразы' },
  ],
}))

export function Path() {
  const store = useStore()
  const goal = store.settings.dailyGoal
  const answered = store.stats.days[todayKey()] || 0
  const next = LESSONS.find((lesson) => !store.course[lesson.id])
  const passed = LESSONS.filter((lesson) => store.course[lesson.id]).length
  const wordsKnown = LESSONS.filter((lesson) => store.course[lesson.id]).reduce((sum, lesson) => sum + lesson.words.length, 0)
  const counts = REVIEW.map((item) => ({ ...item, ...store.countsFor(item.id) }))
  const due = counts.map((item) => ({ ...item, n: item.due }))
  const dueTotal = due.reduce((sum, item) => sum + item.n, 0)
  const fresh = counts[0].fresh
  // Сколько карточек в каждой колоде и сколько из них уже побывало в занятии.
  const decks = useMemo(() => {
    const met = new Set(store.cards.filter((card) => card.state !== 'new').map((card) => card.wordId))
    const rows: Record<string, { total: number; met: number }> = {}
    for (const word of store.pool) {
      const row = (rows[word.listId] ??= { total: 0, met: 0 })
      row.total += 1
      if (met.has(word.id)) row.met += 1
    }
    return rows
  }, [store.pool, store.cards])
  const studying = store.settings.studyLists
  const toggleDeck = (id: string) => {
    const next = studying.includes(id) ? studying.filter((item) => item !== id) : [...studying, id]
    store.updateSettings({ studyLists: next.length ? next : [COURSE_LIST_ID] })
  }
  const [catalog, setCatalog] = useState(false)
  const [explain, setExplain] = useState('')
  useEffect(() => {
    const speed = store.settings.speed === 'brisk' ? 'clear' : store.settings.speed
    for (const beat of EXPLAINERS[0].beats) prefetch(beat.example, store.settings.voice, speed)
  }, [store.settings.speed, store.settings.voice])
  const hour = new Date().getHours()
  const hello = hour < 5 ? 'Поздний час' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер'
  const open = (id: string) => {
    // Первое слово урока звучит само, поэтому звук разрешается прямо в нажатии.
    unlockAudio()
    store.openLesson(id)
  }
  const week = Array.from({ length: 7 }, (_, index) => {
    const date = new Date()
    date.setDate(date.getDate() - (6 - index))
    const key = todayKey(date)
    const n = store.stats.days[key] || 0
    return { key, label: WEEKDAYS[date.getDay()], state: n >= goal ? 'full' : n > 0 ? 'some' : index === 6 ? 'today' : 'none' }
  })

  return (
    <section className="screen">
      <div className="hero">
        <div className="hero-text">
          <p className="eyebrow">{hello}</p>
          <h1>{next ? `Урок ${next.n}. ${next.title}` : 'Курс пройден целиком'}</h1>
          <p className="fine">{next ? next.goal : 'Держи слова в памяти карточками и шлифуй тоны в «Голосе».'}</p>
        </div>
        <Ring className="goal" value={answered / goal} label={String(answered)} caption={answered >= goal ? 'цель взята' : `из ${goal}`} />
      </div>

      <div className="week" aria-label="Последние семь дней">
        {week.map((day) => (
          <span key={day.key} className="day" data-state={day.state}>
            <i />
            <small>{day.label}</small>
          </span>
        ))}
        <b className="streak">{store.stats.streak > 0 ? `${store.stats.streak} ${dayWord(store.stats.streak)} подряд` : 'серия начнётся сегодня'}</b>
      </div>

      {next && (
        <button type="button" className="primary xl" onClick={() => open(next.id)}>
          {passed === 0 ? 'Начать курс' : `Продолжить: урок ${next.n}`}
        </button>
      )}

      <div className="path-quick">
        <button
          type="button"
          className="ghost quick"
          disabled={dueTotal === 0 && fresh === 0}
          onClick={() => {
            const top = due.slice().sort((a, b) => b.n - a.n)[0]
            store.startSession(top.n > 0 ? top.id : 'read')
          }}
        >
          <b>{dueTotal > 0 ? `Повторить: ${dueTotal}` : fresh > 0 ? `Новые карточки: ${fresh}` : 'Повторов нет'}</b>
          <small>
            {dueTotal > 0
              ? due.filter((item) => item.n > 0).map((item) => `${item.label.toLowerCase()} ${item.n}`).join(' · ')
              : fresh > 0
                ? 'из включённых колод'
                : passed > 0
                  ? 'слова вернутся по расписанию'
                  : 'слова придут после урока'}
          </small>
        </button>
        <button type="button" className="ghost quick" onClick={() => store.setTab('voice')}>
          <b>Тон голосом</b>
          <small>микрофон оценит контур</small>
        </button>
      </div>

      <button type="button" className="ghost explain-launch" onClick={() => setCatalog(true)}>
        <b>Разборы</b>
        <small>{EXPLAINERS.length} коротких сцен: фраза, пиньинь и звук</small>
      </button>

      <p className="fine path-total">
        Пройдено {passed} из {LESSONS.length} уроков · {wordsKnown} слов в работе
      </p>

      {catalog && !explain && (
        <ExplainerCatalog
          onClose={() => setCatalog(false)}
          onOpen={(id) => setExplain(id)}
        />
      )}
      {explain && <Explainer id={explain} onClose={() => setExplain('')} />}

      <div className="block" data-art="scrolls">
        <div className="block-head">
          <h2>Колоды до HSK 3</h2>
          <p>Слова с примерами и готовые фразы. Включённая колода даёт до {store.settings.newPerDay} новых карточек в день.</p>
        </div>
        <div className="deck-grid">
          {DECKS.map((deck) => (
            <div key={deck.level} className="deck-row">
              <b>HSK {deck.level}</b>
              {deck.kinds.map((kind) => {
                const row = decks[kind.id] ?? { total: 0, met: 0 }
                return (
                  <button
                    key={kind.id}
                    type="button"
                    className={studying.includes(kind.id) ? 'chip on' : 'chip'}
                    aria-pressed={studying.includes(kind.id)}
                    onClick={() => toggleDeck(kind.id)}
                  >
                    <b>{kind.label}</b>
                    <small>
                      {row.met} из {row.total}
                    </small>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <button type="button" className="text-btn" onClick={() => store.setTab('lists')}>
          Полистать колоды
        </button>
      </div>

      {STAGES.map((stage) => {
        const lessons = LESSONS.filter((lesson) => lesson.stage === stage.id)
        const doneHere = lessons.filter((lesson) => store.course[lesson.id]).length
        return (
          <div key={stage.id} className="stage" data-done={doneHere === lessons.length || undefined}>
            <div className="stage-cover" style={{ backgroundImage: `url(/art/${stage.art}.webp)` }}>
              <span>Этап {stage.id}</span>
              <h2>{stage.title}</h2>
              <p>{stage.hint}</p>
              <em>
                {doneHere}/{lessons.length}
              </em>
            </div>
            <ol className="stage-lessons">
              {lessons.map((lesson) => {
                const record = store.course[lesson.id]
                const current = next?.id === lesson.id
                return (
                  <li key={lesson.id}>
                    <button
                      type="button"
                      className="lesson-row"
                      data-state={record ? 'done' : current ? 'next' : 'ahead'}
                      onClick={() => open(lesson.id)}
                    >
                      <i>{record ? '✓' : lesson.n}</i>
                      <span>
                        <b>{lesson.title}</b>
                        <small>{lesson.goal}</small>
                      </span>
                      <em>{record ? `${record.score}%` : current ? 'сейчас' : `${lesson.words.length} слов`}</em>
                    </button>
                  </li>
                )
              })}
            </ol>
          </div>
        )
      })}
    </section>
  )
}
