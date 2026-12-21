// Запись голоса с микрофона для судьи тонов. Микрофон берётся только на время
// одной попытки: пока он занят, iPhone уводит звук диктора в тихий динамик.
import { PITCH_RATE, resample } from './pitch.ts'

export type Take = {
  /** запись на 16 кГц, обрезанная вокруг речи */
  samples: Float32Array
  /** была ли слышна речь */
  heard: boolean
}

export type MicError = 'denied' | 'missing' | 'failed'

export type Recording = {
  done: Promise<Take>
  stop: () => void
}

type Options = {
  /** громкость 0…1 для живого индикатора */
  onLevel?: (level: number) => void
  /** запись реально пошла */
  onStart?: () => void
  maxSeconds?: number
}

export function micSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
}

type AudioCtor = typeof AudioContext
type Session = { type: string }

function contextCtor(): AudioCtor | null {
  const scope = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor }
  return scope.AudioContext ?? scope.webkitAudioContext ?? null
}

function audioSession(): Session | null {
  const nav = navigator as Navigator & { audioSession?: Session }
  return nav.audioSession ?? null
}

function setSession(type: 'auto' | 'play-and-record') {
  const session = audioSession()
  if (!session) return
  try {
    session.type = type
  } catch {
    // старый Safari без переключения сессии
  }
}

let shared: AudioContext | null = null

/**
 * Вызывать синхронно из касания, до любого await. Иначе iPhone оставляет
 * звуковую сессию в режиме «только слушать» (после образца диктора) и микрофон
 * отдаёт тишину, хотя кнопка уже пишет «Говори».
 */
export function armMic() {
  setSession('play-and-record')
  const Ctor = contextCtor()
  if (!Ctor) return
  if (!shared || shared.state === 'closed') shared = new Ctor()
  if (shared.state !== 'running') void shared.resume().catch(() => undefined)
}

async function openMic() {
  const raw: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 1 },
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: raw })
  } catch (error) {
    if (mapError(error) !== 'failed') throw error
    return navigator.mediaDevices.getUserMedia({ audio: true })
  }
}

function mapError(error: unknown): MicError {
  const name = (error as DOMException)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotFoundError') return 'missing'
  return 'failed'
}

function pickMime() {
  if (typeof MediaRecorder === 'undefined') return null
  for (const type of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return ''
}

function rmsOf(samples: Float32Array) {
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i]
  return samples.length ? Math.sqrt(sum / samples.length) : 0
}

/** Речь по абсолютному порогу: долгий гласный без паузы тоже считается голосом. */
function trimSpeech(samples: Float32Array): Take {
  const frame = 320
  const loud: number[] = []
  for (let i = 0; i < samples.length; i += frame) {
    loud.push(rmsOf(samples.subarray(i, Math.min(samples.length, i + frame))))
  }
  const sorted = [...loud].sort((a, b) => a - b)
  const noise = sorted[Math.floor(sorted.length * 0.1)] ?? 0
  const gate = Math.min(0.06, Math.max(0.015, noise * 2.2))
  let first = -1
  let last = -1
  for (let i = 0; i < loud.length; i += 1) {
    if (loud[i] <= gate) continue
    if (first < 0) first = i
    last = i
  }
  if (first < 0 || last - first < 2) return { samples, heard: false }
  const pad = Math.round(PITCH_RATE * 0.25)
  const from = Math.max(0, first * frame - pad)
  const to = Math.min(samples.length, (last + 1) * frame + pad)
  return { samples: samples.subarray(from, to), heard: true }
}

async function decodeTake(context: AudioContext, blob: Blob): Promise<Take> {
  if (blob.size < 80) return { samples: new Float32Array(0), heard: false }
  const bytes = await blob.arrayBuffer()
  const decoded = await context.decodeAudioData(bytes.slice(0))
  const channel = decoded.getChannelData(0)
  return trimSpeech(resample(channel, decoded.sampleRate, PITCH_RATE))
}

function levelOf(analyser: AnalyserNode, bins: Uint8Array) {
  analyser.getByteTimeDomainData(bins as Uint8Array<ArrayBuffer>)
  let sum = 0
  for (let i = 0; i < bins.length; i += 1) {
    const value = (bins[i] - 128) / 128
    sum += value * value
  }
  return Math.sqrt(sum / bins.length)
}

/** Начинает запись. Вызывать прямо из касания: иначе браузер не даст микрофон. */
export async function record(options: Options = {}): Promise<Recording> {
  const Ctor = contextCtor()
  if (!micSupported() || !Ctor) throw 'missing' satisfies MicError
  armMic()
  let stream: MediaStream
  try {
    stream = await openMic()
  } catch (error) {
    setSession('auto')
    throw mapError(error)
  }

  const context = shared && shared.state !== 'closed' ? shared : new Ctor()
  shared = context
  if (context.state !== 'running') await context.resume().catch(() => undefined)

  const source = context.createMediaStreamSource(stream)
  const analyser = context.createAnalyser()
  analyser.fftSize = 2048
  const mute = context.createGain()
  mute.gain.value = 0
  source.connect(analyser)
  analyser.connect(mute)
  mute.connect(context.destination)

  const mime = pickMime()
  let recorder: MediaRecorder | null = null
  const pieces: Blob[] = []
  if (mime !== null) {
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
      recorder.ondataavailable = (event) => {
        if (event.data.size) pieces.push(event.data)
      }
      recorder.onstop = () => window.setTimeout(() => void conclude(), 30)
      recorder.start()
    } catch {
      recorder = null
    }
  }

  const chunks: Float32Array[] = []
  let processor: ScriptProcessorNode | null = null
  if (!recorder) {
    processor = context.createScriptProcessor(2048, 1, 1)
    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0)
      chunks.push(new Float32Array(input))
      event.outputBuffer.getChannelData(0).fill(0)
    }
    source.connect(processor)
    processor.connect(mute)
  }

  const bins = new Uint8Array(analyser.fftSize)
  const maxSeconds = options.maxSeconds ?? 6
  const started = performance.now()
  let noise = 0.005
  let heardAt = -1
  let lastLoud = -1
  let settled = false
  let finish: (take: Take) => void = () => undefined
  const done = new Promise<Take>((resolve) => {
    finish = resolve
  })

  const release = () => {
    window.clearInterval(timer)
    window.clearTimeout(watchdog)
    processor?.disconnect()
    try {
      source.disconnect()
      analyser.disconnect()
      mute.disconnect()
    } catch {
      // узлы уже разобраны
    }
    stream.getTracks().forEach((track) => track.stop())
  }

  const conclude = async () => {
    if (settled) return
    settled = true
    release()
    try {
      let take: Take
      if (recorder && pieces.length) {
        take = await decodeTake(context, new Blob(pieces, { type: recorder.mimeType || mime || 'audio/mp4' }))
      } else if (chunks.length) {
        const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
        const all = new Float32Array(total)
        let at = 0
        for (const chunk of chunks) {
          all.set(chunk, at)
          at += chunk.length
        }
        take = trimSpeech(resample(all, context.sampleRate, PITCH_RATE))
      } else {
        take = { samples: new Float32Array(0), heard: false }
      }
      finish(take)
    } catch {
      finish({ samples: new Float32Array(0), heard: false })
    } finally {
      if (shared === context) shared = null
      void context.close().catch(() => undefined)
      setSession('auto')
    }
  }

  const stop = () => {
    if (settled) return
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop()
      return
    }
    void conclude()
  }

  const timer = window.setInterval(() => {
    const rms = levelOf(analyser, bins)
    const seconds = (performance.now() - started) / 1000
    options.onLevel?.(Math.min(1, rms * 8))
    // Тихие кадры двигают пол, громкий гласный — нет: иначе порог вырастает выше голоса.
    if (rms < 0.02) noise = Math.min(0.02, noise * 0.8 + rms * 0.2)
    const gate = Math.min(0.05, Math.max(0.015, noise * 2.5))
    if (seconds > 0.2 && rms > gate) {
      if (heardAt < 0) heardAt = seconds
      lastLoud = seconds
    }
    const quiet = lastLoud < 0 ? 0 : seconds - lastLoud
    if (heardAt >= 0 && quiet > 0.7) stop()
    else if (seconds > maxSeconds) stop()
  }, 50)
  const watchdog = window.setTimeout(() => stop(), (maxSeconds + 0.6) * 1000)

  options.onStart?.()
  return { done, stop }
}

/** Запись ученика как звуковой файл — чтобы переслушать себя. */
export function takeUrl(samples: Float32Array): string {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const tag = (at: number, text: string) => [...text].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, PITCH_RATE, true)
  view.setUint32(28, PITCH_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  let peak = 0
  for (let i = 0; i < samples.length; i += 1) peak = Math.max(peak, Math.abs(samples[i]))
  const gain = peak > 0 ? Math.min(6, 0.85 / peak) : 1
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i] * gain))
    view.setInt16(44 + i * 2, value * 32767, true)
  }
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }))
}
