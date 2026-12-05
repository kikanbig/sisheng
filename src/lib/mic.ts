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

function contextCtor(): AudioCtor | null {
  const scope = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor }
  return scope.AudioContext ?? scope.webkitAudioContext ?? null
}

/** Начинает запись. Вызывать прямо из касания: иначе браузер не даст микрофон. */
export async function record(options: Options = {}): Promise<Recording> {
  const Ctor = contextCtor()
  if (!micSupported() || !Ctor) throw 'missing' satisfies MicError
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    })
  } catch (error) {
    const name = (error as DOMException)?.name
    throw (name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' ? 'missing' : 'failed') satisfies MicError
  }

  const context = new Ctor()
  if (context.state === 'suspended') await context.resume().catch(() => undefined)
  const source = context.createMediaStreamSource(stream)
  const node = context.createScriptProcessor(2048, 1, 1)
  const mute = context.createGain()
  mute.gain.value = 0

  const rate = context.sampleRate
  const chunks: Float32Array[] = []
  const maxSeconds = options.maxSeconds ?? 6
  let total = 0
  let noise = Infinity
  let speechAt = -1
  let lastLoud = -1
  let finished = false
  let finish: (take: Take) => void = () => undefined
  const done = new Promise<Take>((resolve) => {
    finish = resolve
  })

  const stop = () => {
    if (finished) return
    finished = true
    node.onaudioprocess = null
    try {
      source.disconnect()
      node.disconnect()
      mute.disconnect()
    } catch {
      // узлы уже разобраны
    }
    stream.getTracks().forEach((track) => track.stop())
    void context.close().catch(() => undefined)

    const all = new Float32Array(total)
    let at = 0
    for (const chunk of chunks) {
      all.set(chunk, at)
      at += chunk.length
    }
    // Оставляем речь с запасом по краям: тишина до и после судье ни к чему.
    const pad = Math.round(rate * 0.3)
    const from = speechAt < 0 ? 0 : Math.max(0, speechAt - pad)
    const to = lastLoud < 0 ? total : Math.min(total, lastLoud + pad)
    finish({ samples: resample(all.subarray(from, to), rate, PITCH_RATE), heard: speechAt >= 0 })
  }

  node.onaudioprocess = (event) => {
    if (finished) return
    const input = event.inputBuffer.getChannelData(0)
    const copy = new Float32Array(input)
    let sum = 0
    for (let i = 0; i < copy.length; i += 1) sum += copy[i] * copy[i]
    const rms = Math.sqrt(sum / copy.length)
    // Первые доли секунды микрофон «просыпается» и щёлкает: в запись их не берём.
    const seconds = total / rate
    chunks.push(copy)
    total += copy.length
    options.onLevel?.(Math.min(1, rms * 9))
    if (seconds > 0.12) noise = Math.min(noise, Math.max(rms, 0.0008))
    const gate = Math.max(0.014, (Number.isFinite(noise) ? noise : 0.004) * 3.2)
    if (seconds > 0.15 && rms > gate) {
      if (speechAt < 0) speechAt = Math.max(0, total - copy.length * 2)
      lastLoud = total
    }
    const quiet = lastLoud < 0 ? 0 : (total - lastLoud) / rate
    if (speechAt >= 0 && quiet > 0.75) stop()
    else if (speechAt < 0 && seconds > 4.5) stop()
    else if (seconds > maxSeconds) stop()
  }

  source.connect(node)
  node.connect(mute)
  mute.connect(context.destination)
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
