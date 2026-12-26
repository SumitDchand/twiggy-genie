/**
 * R50: Genie's natural voice. The Kokoro-82M model runs in a worker (public/voice/natural-voice.worker.js), so the page
 * never waits on it. Nothing is downloaded until the person agrees in the read-aloud panel. Reply text stays in this
 * browser. Each reply is spoken in pieces: the next one is generated while the queued audio plays, and sized
 * (nextChunkMax) at this device's measured speed so it is ready before the queue runs out.
 * dispose() ends the worker, which frees its memory, when read-aloud is turned off.
 */
import {NATURAL_MODEL_URL, nextChunkMax, spokenLength, takeChunk, tooSlow} from './voice.ts'

export type NaturalEvents = {
  progress(loaded: number, total: number): void
  ready(): void
  /** The download or the model failed: the page falls back to the device voice. */
  failed(reason: string): void
  /** This device generates speech much slower than it plays: the page falls back to the device voice. */
  slow(): void
  speaking(on: boolean): void
}

export type NaturalVoice = {load(): void, speak(text: string): void, stop(): void, dispose(): void}

type Out = {type: 'progress', loaded: number, total: number} | {type: 'ready', ms: number} |
  {type: 'audio', id: number, samples: Float32Array, rate: number, ms: number} | {type: 'error', id?: number, message: string}

/** True when the model is already in this browser's cache, so turning the voice on needs no download. */
export async function naturalCached(): Promise<boolean> {
  try { return !!(await (await caches.open('transformers-cache')).match(NATURAL_MODEL_URL)) } catch { return false }
}

/** Create on a click (browsers start audio only after a user gesture). */
export function createNaturalVoice(on: NaturalEvents): NaturalVoice {
  const worker = new Worker('/voice/natural-voice.worker.js', {type:'module'})
  const audio = new AudioContext()
  void audio.resume()
  let turn = 0, rest = '', sent = 0, msPerChar: number | null = null, ends = 0, live = 0, checked = false, gone = false
  const sources = new Set<AudioBufferSourceNode>()
  const next = () => {
    if (!rest) return
    const [text, more] = takeChunk(rest, nextChunkMax(Math.max(0, ends - audio.currentTime), msPerChar, sent))
    rest = more; sent = spokenLength(text); worker.postMessage({type:'speak', id:turn, text})
  }

  worker.onmessage = ({data}: MessageEvent<Out>) => {
    if (gone) return
    if (data.type === 'progress') on.progress(data.loaded, data.total)
    else if (data.type === 'ready') on.ready()
    else if (data.type === 'error') { if (data.id === undefined || data.id === turn) on.failed(data.message) }
    else if (data.type === 'audio' && data.id === turn) {
      const seconds = data.samples.length / data.rate
      if (!checked) { checked = true; if (tooSlow(data.ms, seconds)) { on.slow(); return } }
      if (sent) { const m = data.ms / sent; msPerChar = msPerChar ? msPerChar * 0.5 + m * 0.5 : m }
      const buffer = audio.createBuffer(1, data.samples.length, data.rate)
      buffer.copyToChannel(new Float32Array(data.samples), 0)
      const src = audio.createBufferSource(); src.buffer = buffer; src.connect(audio.destination)
      const at = Math.max(audio.currentTime + 0.05, ends); src.start(at); ends = at + seconds
      sources.add(src); live++; on.speaking(true)
      src.onended = () => { sources.delete(src); if (--live === 0 && !rest) on.speaking(false) }
      next()
    }
  }
  worker.onerror = () => { if (!gone) on.failed('The voice worker stopped.') }

  const stop = () => {
    turn++; rest = ''; ends = 0; live = 0
    for (const s of sources) { s.onended = null; try { s.stop() } catch { /* not started */ } }
    sources.clear(); on.speaking(false)
  }
  return {
    load: () => worker.postMessage({type:'load'}),
    speak(text) { stop(); void audio.resume(); rest = text; next() },
    stop,
    dispose() { if (gone) return; stop(); gone = true; worker.terminate(); void audio.close() },
  }
}
