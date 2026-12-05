import { LESSONS, STAGES } from '../data/course'
import { unlockAudio } from '../lib/audio'
import { dayWord, todayKey } from '../lib/srs'
import { useStore } from '../store'
import type { Mode } from '../types'
import { Ring } from './Ring'

const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']
const REVIEW: { id: Mode; label: string }[] = [
  { id: 'read', label: 'Чтение' },
  { id: 'listen', label: 'Слух' },
  { id: 'recall', label: 'С русского' },
]

export function Path() {
  const store = useStore()
  const goal = store.settings.dailyGoal
  const answered = store.stats.days[todayKey()] || 0
  const next = LESSONS.find((lesson) => !store.course[lesson.id])
  const passed = LESSONS.filter((lesson) => store.course[lesson.id]).length
  const wordsKnown = LESSONS.filter((lesson) => store.course[lesson.id]).reduce((sum, lesson) => sum + lesson.words.length, 0)
  const due = REVIEW.map((item) => ({ ...item, n: store.countsFor(item.id).due }))
  const dueTotal = due.reduce((sum, item) => sum + item.n, 0)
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
          disabled={dueTotal === 0}
          onClick={() => {
            const top = due.slice().sort((a, b) => b.n - a.n)[0]
            if (top.n > 0) store.startSession(top.id)
          }}
        >
          <b>{dueTotal > 0 ? `Повторить: ${dueTotal}` : 'Повторов нет'}</b>
          <small>{dueTotal > 0 ? due.filter((item) => item.n > 0).map((item) => `${item.label.toLowerCase()} ${item.n}`).join(' · ') : passed > 0 ? 'слова вернутся по расписанию' : 'слова придут после урока'}</small>
        </button>
        <button type="button" className="ghost quick" onClick={() => store.setTab('voice')}>
          <b>Тон голосом</b>
          <small>микрофон оценит контур</small>
        </button>
      </div>

      <p className="fine path-total">
        Пройдено {passed} из {LESSONS.length} уроков · {wordsKnown} слов в работе
      </p>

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
