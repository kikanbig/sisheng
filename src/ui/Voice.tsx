import { useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { PAIRS, SANDHI, SINGLES, type VoiceItem } from '../data/voice'
import { prefetch, stopSpeech } from '../lib/audio'
import { scaleOf } from '../lib/tone'
import { useStore } from '../store'
import { Contour, toneName } from './Pinyin'
import { ToneCoach } from './ToneCoach'

type Drill = { title: string; hint?: string; items: VoiceItem[] }

const ROWS = [1, 2, 3, 4]
const COLS = [1, 2, 3, 4, 0]

function shuffle<T>(list: T[]) {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function heat(row: [number, number] | undefined) {
  if (!row || row[1] < 1) return 'none'
  const share = row[0] / row[1]
  return share >= 0.8 ? 'good' : share >= 0.5 ? 'close' : 'miss'
}

export function Voice() {
  const store = useStore()
  const [drill, setDrill] = useState<Drill | null>(null)
  const scale = scaleOf(store.voice.profile)
  const tried = Object.values(store.voice.tones).reduce((sum, row) => sum + row[1], 0)
  // Самое слабое сочетание из уже испытанных — с него стоит начать.
  const weakest = useMemo(() => {
    const rows = Object.entries(store.voice.pairs).filter(([, row]) => row[1] >= 2)
    rows.sort((a, b) => a[1][0] / a[1][1] - b[1][0] / b[1][1])
    return rows[0] && rows[0][1][0] / rows[0][1][1] < 0.8 ? rows[0][0] : null
  }, [store.voice.pairs])

  function open(next: Drill) {
    next.items.slice(0, 3).forEach((item) => prefetch(item.hanzi, store.settings.voice, store.settings.speed))
    setDrill(next)
  }

  const pairTitle = (key: string) => `${key[0]}-й + ${key[1] === '0' ? 'лёгкий' : `${key[1]}-й`}`

  return (
    <section className="screen">
      <div className="hero-text">
        <p className="eyebrow">Голос</p>
        <h1>Скажи — и увидишь свой тон</h1>
        <p className="fine">
          {scale?.sure
            ? 'Высота твоего голоса уже измерена: первый тон сверяется с твоим верхом, третий — с твоим низом.'
            : 'Первые несколько попыток приложение запоминает высоту твоего голоса. Дальше оценка станет точнее.'}
        </p>
      </div>

      <div className="tone-cards">
        {ROWS.map((tone) => {
          const row = store.voice.tones[tone]
          return (
            <button
              key={tone}
              type="button"
              className="tone-card"
              data-heat={heat(row)}
              onClick={() => open({ title: `${tone}-й тон`, hint: toneName(tone), items: shuffle(SINGLES[tone]) })}
            >
              <Contour tone={tone} />
              <b>{tone}-й</b>
              <small>{row && row[1] > 0 ? `${Math.round((row[0] / row[1]) * 100)}%` : 'начать'}</small>
            </button>
          )
        })}
      </div>

      <button
        type="button"
        className="primary xl"
        onClick={() =>
          open({
            title: 'Четыре тона вперемешку',
            hint: 'Один слог, каждый раз новый тон',
            items: shuffle(ROWS.flatMap((tone) => shuffle(SINGLES[tone]).slice(0, 3))),
          })
        }
      >
        Разминка: 12 слогов
      </button>

      <div className="block">
        <div className="block-head">
          <h2>Пары тонов</h2>
          <p>В словах тон зависит от соседа. Двадцать сочетаний — вся мелодика китайского слова. Строка — первый слог, столбец — второй.</p>
        </div>
        <div className="pair-grid" role="grid">
          <span />
          {COLS.map((col) => (
            <span key={col} className="pair-head">
              {col === 0 ? '·' : col}
            </span>
          ))}
          {ROWS.map((row) => (
            <FragmentRow key={row} row={row}>
              {COLS.map((col) => {
                const key = `${row}${col}`
                const stat = store.voice.pairs[key]
                return (
                  <button
                    key={key}
                    type="button"
                    className="pair-cell"
                    data-heat={heat(stat)}
                    aria-label={`Пара ${pairTitle(key)}`}
                    onClick={() => open({ title: pairTitle(key), hint: PAIRS[key].map((item) => item.hanzi).join(' · '), items: PAIRS[key] })}
                  >
                    {stat && stat[1] > 0 ? `${Math.round((stat[0] / stat[1]) * 100)}` : PAIRS[key][0].hanzi}
                  </button>
                )
              })}
            </FragmentRow>
          ))}
        </div>
        {weakest && (
          <button type="button" className="ghost" onClick={() => open({ title: pairTitle(weakest), hint: 'Здесь пока выходит хуже всего', items: PAIRS[weakest] })}>
            Подтянуть слабое: {pairTitle(weakest)}
          </button>
        )}
      </div>

      <div className="block" data-art="ink">
        <div className="block-head">
          <h2>Когда тон меняется</h2>
          <p>Три правила, без которых речь звучит по слогам.</p>
        </div>
        <div className="sandhi-list">
          {SANDHI.map((group) => (
            <button key={group.title} type="button" className="chip" onClick={() => open({ title: group.title, hint: group.rule, items: group.items })}>
              <b>{group.title}</b>
              <small>{group.items.map((item) => item.hanzi).join(' ')}</small>
            </button>
          ))}
        </div>
      </div>

      <div className="block" data-art="voice">
        <div className="block-head">
          <h2>Слух</h2>
          <p>Минимальные пары: звучит слог, ты выбираешь тон на слух.</p>
        </div>
        <button type="button" className="ghost" onClick={() => store.startSession('tones', 10)}>
          Тренировать ухо
        </button>
      </div>

      {tried > 0 && (
        <button type="button" className="text-btn" onClick={store.resetVoice}>
          Измерить голос заново
        </button>
      )}

      {drill && <DrillSheet drill={drill} onClose={() => setDrill(null)} />}
    </section>
  )
}

function FragmentRow({ row, children }: { row: number; children: ReactNode }) {
  return (
    <>
      <span className="pair-head">{row}</span>
      {children}
    </>
  )
}

function DrillSheet({ drill, onClose }: { drill: Drill; onClose: () => void }) {
  const store = useStore()
  const [index, setIndex] = useState(0)
  const [good, setGood] = useState(0)
  const [tries, setTries] = useState(0)
  const [passed, setPassed] = useState(false)
  const item = drill.items[index]
  const finished = index >= drill.items.length

  function next() {
    stopSpeech()
    const following = drill.items[index + 2]
    if (following) prefetch(following.hanzi, store.settings.voice, store.settings.speed)
    setIndex(index + 1)
    setPassed(false)
  }

  // Лист живёт в body: иначе шапка и вкладки приложения ложатся поверх него.
  return createPortal(
    <div className="practice" role="dialog" aria-modal="true" aria-label={drill.title}>
      <div className="practice-sheet">
        <header className="practice-top">
          <button
            type="button"
            className="practice-close"
            onClick={() => {
              stopSpeech()
              onClose()
            }}
          >
            Назад
          </button>
          <span className="eyebrow">
            {drill.title} · {Math.min(index + 1, drill.items.length)}/{drill.items.length}
          </span>
        </header>
        {finished ? (
          <div className="coach-finish">
            <h2>Круг пройден</h2>
            <p>
              Чисто получилось: {good} из {drill.items.length}. Всего попыток: {tries}.
            </p>
            <button
              type="button"
              className="primary"
              onClick={() => {
                setIndex(0)
                setGood(0)
                setTries(0)
              }}
            >
              Ещё круг
            </button>
            <button type="button" className="ghost" onClick={onClose}>
              Готово
            </button>
          </div>
        ) : (
          <>
            {drill.hint && <p className="fine coach-hint">{drill.hint}</p>}
            <ToneCoach
              key={`${index}:${item.hanzi}`}
              hanzi={item.hanzi}
              pinyin={item.pinyin}
              ru={item.ru}
              onResult={(verdict) => {
                if (verdict.problem) return
                setTries((value) => value + 1)
                const clean = verdict.syllables.every((row) => row.mark === 'good' || row.mark === 'skip')
                if (clean && !passed) {
                  setPassed(true)
                  setGood((value) => value + 1)
                }
              }}
            />
            <button type="button" className={passed ? 'primary' : 'ghost'} onClick={next}>
              {passed ? 'Дальше' : 'Пропустить'}
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
