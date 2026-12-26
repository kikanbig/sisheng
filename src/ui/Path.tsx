import { useEffect, useMemo, useState } from 'react'
import { COURSE_LIST_ID, COURSE_VERSION, LESSONS, STAGES } from '../data/course'
import { EXPLAINERS } from '../data/explainers'
import { prefetch, unlockAudio } from '../lib/audio'
import { DAILY_CAP, dayWord, todayKey, wordsLabel } from '../lib/srs'
import { useStore } from '../store'
import { Explainer, ExplainerCatalog } from './Explainer'
import { Ring } from './Ring'

const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']
/** Столько проверок голоса закрывают дневной план. */
const VOICE_GOAL = 5

type Task = { id: 'review' | 'lesson' | 'voice'; state: 'done' | 'todo' | 'idle'; title: string; hint: string; cta: string; go: () => void }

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
  const explained = EXPLAINERS.filter((item) => store.explained[item.id]).length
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
  const today = todayKey()
  const percent = (id: string) => {
    const draft = store.drafts[id]
    return draft && draft.version === COURSE_VERSION ? Math.round((draft.index / draft.steps.length) * 100) : 0
  }
  const { due, fresh, grow } = store.daily
  const extra = fresh + grow
  const reviewed = useMemo(() => store.cards.some((card) => card.last && todayKey(new Date(card.last)) === today), [store.cards, today])
  const lessonToday = Object.values(store.course).some((row) => todayKey(new Date(row.at)) === today)
  const voiced = store.voice.day?.key === today ? store.voice.day.n : 0
  const review: Task = {
    id: 'review',
    state: due + extra > 0 ? 'todo' : reviewed ? 'done' : 'idle',
    title: due > 0 ? `Повторить: ${due}` : extra > 0 ? `Новые карточки: ${extra}` : reviewed ? 'Повторение на сегодня сделано' : 'Повторов пока нет',
    hint:
      due > DAILY_CAP
        ? `по ${DAILY_CAP} за подход, сначала самые забытые`
        : due > 0
          ? extra > 0
            ? `чтение, слух и перевод вместе, ещё ${extra} новых`
            : 'чтение, слух и перевод вместе'
          : extra > 0
            ? 'из включённых колод'
            : passed > 0
              ? 'слова вернутся по расписанию'
              : 'слова придут после первого урока',
    cta: due > 0 ? `Повторить ${Math.min(due, DAILY_CAP)} ${wordsLabel(Math.min(due, DAILY_CAP))}` : `Новые карточки: ${extra}`,
    go: () => {
      unlockAudio()
      store.startDaily()
    },
  }
  const started = next ? percent(next.id) : 0
  const lesson: Task = {
    id: 'lesson',
    state: lessonToday ? 'done' : next ? 'todo' : 'idle',
    title: !next ? 'Курс пройден целиком' : lessonToday ? 'Урок на сегодня пройден' : `Урок ${next.n}. ${next.title}`,
    hint: !next
      ? 'любой урок можно открыть ещё раз'
      : started
        ? `${lessonToday ? `урок ${next.n} ` : ''}пройден на ${started}%, продолжишь с этого места`
        : lessonToday
          ? `дальше урок ${next.n}. ${next.title}`
          : next.goal,
    cta: next ? (passed === 0 && !started ? 'Начать курс' : started ? `Продолжить урок ${next.n}` : `Начать урок ${next.n}`) : '',
    go: () => next && open(next.id),
  }
  const voice: Task = {
    id: 'voice',
    state: voiced >= VOICE_GOAL ? 'done' : 'todo',
    title: voiced >= VOICE_GOAL ? 'Тоны голосом потренированы' : voiced > 0 ? `Тоны голосом: ${voiced} из ${VOICE_GOAL}` : 'Тоны голосом',
    hint: 'скажи пять слов, микрофон оценит контур',
    cta: 'Тренировать тоны',
    go: () => store.setTab('voice'),
  }
  const tasks = [review, lesson, voice]
  const counted = tasks.filter((task) => task.state !== 'idle')
  const ready = counted.filter((task) => task.state === 'done').length
  // Сначала то, что вот-вот забудется, затем новый урок, новые карточки и голос.
  const order = due > 0 ? [review, lesson, voice] : [lesson, review, voice]
  const now = order.find((task) => task.state === 'todo')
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
          <h1>{!now ? 'План на сегодня выполнен' : ready > 0 ? `Сделано ${ready} из ${counted.length}` : 'План на сегодня'}</h1>
          <p className="fine">
            Пройдено {passed} из {LESSONS.length} уроков, {wordsKnown} {wordsLabel(wordsKnown)} в работе
          </p>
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

      <ol className="plan">
        {tasks.map((task) => (
          <li key={task.id}>
            <button type="button" className="lesson-row" data-state={task.state === 'done' ? 'done' : task === now ? 'next' : 'ahead'} disabled={task.state === 'idle'} onClick={task.go}>
              <i aria-hidden="true">{task.state === 'done' ? '✓' : task.id === 'review' ? '复' : task.id === 'lesson' ? '课' : '声'}</i>
              <span>
                <b>{task.title}</b>
                <small>{task.hint}</small>
              </span>
            </button>
          </li>
        ))}
      </ol>

      {now && (
        <button type="button" className="primary xl" onClick={now.go}>
          {now.cta}
        </button>
      )}

      <button type="button" className="ghost explain-launch" onClick={() => setCatalog(true)}>
        <b>Разборы</b>
        <small>{explained > 0 ? `пройдено ${explained} из ${EXPLAINERS.length}` : `короткие сцены с проверкой в конце, всего ${EXPLAINERS.length}`}</small>
      </button>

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
                const part = percent(lesson.id)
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
                      <em>{part ? `начат, ${part}%` : record ? `${record.score}%` : current ? 'сейчас' : `${lesson.words.length} слов`}</em>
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
