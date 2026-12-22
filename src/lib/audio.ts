import type { Speed } from '../types'
import { cacheAudio, readAudio } from './db'
import { VOICES, voiceById } from './voices'

export function isPhrase(text: string) {
  const han = [...text].filter((char) => /\p{Script=Han}/u.test(char)).length
  return han >= 5 || /[。！？!?…]/.test(text)
}

const DEVICE_RATE: Record<Speed, number> = {
  slow: 0.62,
  steady: 0.78,
  clear: 0.9,
  brisk: 1.02,
}

const memory = new Map<string, string>()
const loading = new Map<string, Promise<string | undefined>>()
let player: HTMLAudioElement | null = null
let ticket = 0

export type SpeakResult = 'neural' | 'device' | 'miss' | 'cancelled'

function element() {
  if (!player) {
    player = new Audio()
    player.preload = 'auto'
    player.setAttribute('playsinline', 'true')
  }
  return player
}

let audioCtx: AudioContext | null = null
let resumeTask: Promise<void> | null = null
let bufferNode: AudioBufferSourceNode | null = null
let bufferDone: (() => void) | null = null
let primed = false
const decoded = new Map<string, AudioBuffer>()

function context() {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!audioCtx) audioCtx = new Ctor()
  return audioCtx
}

function stopBuffer() {
  const release = bufferDone
  bufferDone = null
  if (bufferNode) {
    bufferNode.onended = null
    try {
      bufferNode.stop()
    } catch {
      // узел уже доиграл
    }
    bufferNode.disconnect()
    bufferNode = null
  }
  release?.()
}

export function unlockAudio() {
  const ctx = context()
  if (!ctx) return
  // iPhone пускает звук только после касания. Контекст, запущенный в жесте,
  // потом играет и запись, которая догрузилась уже после жеста.
  if (ctx.state !== 'running') resumeTask = ctx.resume().then(() => undefined).catch(() => undefined)
  if (primed) return
  try {
    const silence = ctx.createBuffer(1, 1, ctx.sampleRate || 44100)
    const node = ctx.createBufferSource()
    node.buffer = silence
    node.connect(ctx.destination)
    node.start()
    primed = true
  } catch {
    // контекст ещё закрыт — следующее касание попробует снова
  }
}

async function runningContext() {
  const ctx = context()
  if (!ctx) return null
  // На iPhone контекст бывает не только suspended, но и interrupted.
  if (ctx.state !== 'running' && resumeTask) await resumeTask
  if (ctx.state !== 'running') {
    try {
      await ctx.resume()
    } catch {
      return null
    }
  }
  return ctx.state === 'running' ? ctx : null
}

async function playBuffer(url: string, mine: number) {
  const ctx = await runningContext()
  if (!ctx || mine !== ticket) return false
  try {
    let buffer = decoded.get(url)
    if (!buffer) {
      const data = await fetch(url).then((response) => response.arrayBuffer())
      if (mine !== ticket) return false
      buffer = await ctx.decodeAudioData(data.slice(0))
      decoded.set(url, buffer)
    }
    if (mine !== ticket) return false
    stopBuffer()
    if (player) {
      player.loop = false
      player.pause()
    }
    const node = ctx.createBufferSource()
    node.buffer = buffer
    node.connect(ctx.destination)
    bufferNode = node
    const ended = new Promise<void>((resolve) => {
      bufferDone = resolve
      node.onended = () => resolve()
    })
    node.start()
    await ended
    return mine === ticket
  } catch {
    return false
  }
}

export function stopSpeech() {
  ticket += 1
  stopBuffer()
  if (player) {
    player.loop = false
    player.pause()
  }
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
}

function playUrl(url: string, mine: number): Promise<boolean> {
  if (mine !== ticket) return Promise.resolve(false)
  const audio = element()
  audio.loop = false
  audio.src = url
  try {
    audio.currentTime = 0
  } catch {
    // адрес ещё не открылся — play всё равно стартует с начала
  }
  const pending = audio.play()
  if (!pending) return Promise.resolve(mine === ticket)
  return pending.then(
    () => mine === ticket,
    async (error: unknown) => {
      if (mine !== ticket) return false
      const name = error instanceof Error ? error.name : ''
      if (name !== 'AbortError' && name !== 'NotAllowedError') return false
      try {
        await audio.play()
        return mine === ticket
      } catch {
        return false
      }
    },
  )
}

function deviceSpeak(text: string, speed: Speed, phrase: boolean, mine: number) {
  return new Promise<boolean>((resolve) => {
    if (mine !== ticket || typeof speechSynthesis === 'undefined') {
      resolve(false)
      return
    }
    const audio = element()
    audio.loop = false
    audio.pause()
    const utter = new SpeechSynthesisUtterance(text)
    const voices = speechSynthesis.getVoices()
    const voice = voices.find((item) => item.lang.toLowerCase().startsWith('zh'))
    if (voice) utter.voice = voice
    utter.lang = 'zh-CN'
    utter.rate = Math.max(0.55, DEVICE_RATE[speed] - (phrase ? 0.14 : 0))
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      window.clearInterval(pulse)
      resolve(ok && mine === ticket)
    }
    utter.onend = () => finish(true)
    utter.onerror = () => finish(false)
    const pulse =
      [...text].length > 40
        ? window.setInterval(() => {
            if (!speechSynthesis.speaking) return
            speechSynthesis.pause()
            speechSynthesis.resume()
          }, 8000)
        : 0
    window.setTimeout(() => {
      if (mine !== ticket) {
        finish(false)
        return
      }
      speechSynthesis.resume()
      speechSynthesis.speak(utter)
    }, 40)
  })
}

function speechPieces(text: string) {
  const clean = text.replace(/\s+/g, ' ').trim()
  if ([...clean].length <= 80) return [clean]
  const sentences = clean.split(/(?<=[。！？!?…；;])/u).map((part) => part.trim()).filter(Boolean)
  const out: string[] = []
  for (const sentence of sentences.length ? sentences : [clean]) {
    if ([...sentence].length <= 80) {
      out.push(sentence)
      continue
    }
    let buffer = ''
    for (const part of sentence.split(/(?<=[，,、])/u)) {
      if (buffer && [...(buffer + part)].length > 80) {
        out.push(buffer.trim())
        buffer = part
      } else buffer += part
    }
    if (buffer.trim()) out.push(buffer.trim())
  }
  return out.length ? out : [clean.slice(0, 80)]
}

function withTimeout<T>(promise: Promise<T>, ms: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('timeout')), ms)
    promise.then(resolve, reject).finally(() => window.clearTimeout(timer))
  })
}

function waitEnded(mine: number) {
  const audio = element()
  if (mine !== ticket || audio.paused || audio.ended) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const finish = () => {
      audio.removeEventListener('ended', finish)
      window.clearInterval(watch)
      resolve()
    }
    const watch = window.setInterval(() => {
      if (mine !== ticket || audio.paused) finish()
    }, 200)
    audio.addEventListener('ended', finish)
  })
}

function cacheKey(text: string, voiceId: string, speed: Speed, mode: 'tones' | 'vocab') {
  const phrase = mode !== 'tones' && isPhrase(text)
  return { phrase, key: `${voiceId}|${speed}|${phrase ? 'line' : mode}|${text}` }
}

function loadUrl(key: string, text: string, voiceId: string, speed: Speed, mode: 'tones' | 'vocab', mine: number | null) {
  const known = memory.get(key)
  if (known) return Promise.resolve(known)
  const existing = loading.get(key)
  if (existing) {
    return existing.then((url) => (mine !== null && mine !== ticket ? undefined : url))
  }
  const job = (async () => {
    const cached = await readAudio(key).catch(() => undefined)
    if (cached) {
      const url = URL.createObjectURL(cached)
      memory.set(key, url)
      return url
    }
    const response = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, voice: voiceId, speed, mode }),
    })
    if (!response.ok) throw new Error(String(response.status))
    const blob = await response.blob()
    if (blob.size < 200) throw new Error('empty-audio')
    if (memory.has(key)) return memory.get(key)
    const url = URL.createObjectURL(blob)
    memory.set(key, url)
    void cacheAudio(key, blob).catch(() => undefined)
    return url
  })().finally(() => loading.delete(key))
  loading.set(key, job)
  return job.then((url) => (mine !== null && mine !== ticket ? undefined : url))
}

export function prefetch(text: string, voiceId: string, speed: Speed, mode: 'tones' | 'vocab' = 'vocab') {
  const clean = text.trim()
  if (!clean) return
  const first = speechPieces(clean)[0]
  const { key } = cacheKey(first, voiceId, speed, mode)
  if (memory.has(key)) return
  void loadUrl(key, first, voiceId, speed, mode, null).catch(() => undefined)
}

async function playNeural(url: string, mine: number) {
  if (mine !== ticket) return false
  if (await playBuffer(url, mine)) return true
  if (mine !== ticket) return false
  const played = await playUrl(url, mine)
  if (played) await waitEnded(mine)
  return played && mine === ticket
}

async function speakPiece(
  text: string,
  voiceId: string,
  speed: Speed,
  mode: 'tones' | 'vocab',
  mine: number,
): Promise<SpeakResult> {
  const { phrase, key } = cacheKey(text, voiceId, speed, mode)
  const known = memory.get(key)
  if (known) {
    // play() вызывается до первого await: iPhone пускает звук только из самого касания.
    const started = playUrl(known, mine)
    if (await started) {
      await waitEnded(mine)
      return mine === ticket ? 'neural' : 'miss'
    }
    if (mine !== ticket) return 'miss'
    if (await playBuffer(known, mine)) return 'neural'
    return (await deviceSpeak(text, speed, phrase, mine)) ? 'device' : 'miss'
  }
  let url: string | undefined
  try {
    url = await withTimeout(loadUrl(key, text, voiceId, speed, mode, mine), 6500)
  } catch {
    url = undefined
  }
  if (mine !== ticket) return 'miss'
  if (url && (await playNeural(url, mine))) return mine === ticket ? 'neural' : 'miss'
  return (await deviceSpeak(text, speed, phrase, mine)) ? 'device' : 'miss'
}

export async function speak(
  text: string,
  voiceId: string,
  speed: Speed,
  mode: 'tones' | 'vocab' = 'vocab',
): Promise<SpeakResult> {
  const clean = text.trim()
  if (!clean) return 'miss'
  unlockAudio()
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
  const mine = ++ticket
  stopBuffer()
  if (player) {
    player.loop = false
    player.pause()
  }
  let result: SpeakResult = 'miss'
  for (const piece of speechPieces(clean)) {
    if (mine !== ticket) return 'cancelled'
    const part = await speakPiece(piece, voiceId, speed, mode, mine)
    // Новое касание «Слушать» отменило эту запись: это не сбой, повторять её не нужно.
    if (mine !== ticket) return 'cancelled'
    if (part === 'neural') result = 'neural'
    else if (part === 'device' && result !== 'neural') result = 'device'
  }
  return result
}

export function pickVoice(preferred: string, mix: boolean): string {
  if (!mix) return voiceById(preferred).id
  const pool = VOICES.map((voice) => voice.id)
  return pool[Math.floor(Math.random() * pool.length)]
}
