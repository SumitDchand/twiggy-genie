/**
 * R42 (bonus X1): voice ordering, speech in and out, with the browser's own Web Speech API (no dependency, no key).
 * Speech in: the browser turns speech into text, and the page sends that text like a typed message. Speech out:
 * Genie's replies are read with speechSynthesis. These helpers are pure so they can be tested without audio.
 *
 * Safety: a spoken message never gives consent on its own. While an order review waits for “yes”, or when the words
 * are only a consent word, the transcript goes into the message box and the person sends it by hand, so a misheard
 * word cannot place or cancel an order.
 */
import type {Choice} from '../../../src/agent/contract.ts'
import {friendly, type Row} from './view.ts'

export const VOICE_NOTE = 'Voice uses your browser’s speech service. In Chrome, audio goes to Google to be turned into text; Twiggy receives only the text. Some browsers’ natural reading voices also run online.'

const CONSENT = /^(?:yes|yeah|yep|yup|ok(?:ay)?|sure|confirm|haan|haa|ha|ji|no|nope|nahi|nahin|cancel|stop|place (?:the |my )?order|go ahead|do it)\b[\s.!]*$/i

/** What to do with a finished transcript: send it, or put it in the box for the person to check and send. */
export function voiceAction(transcript: string, reviewOpen: boolean): 'send' | 'review' | null {
  const text = transcript.trim()
  if (!text) return null
  return reviewOpen || CONSENT.test(text) ? 'review' : 'send'
}

const money = (text: string) => text.replace(/₹\s?([\d,]+)/g, (_, n: string) => n.replaceAll(',', '') + ' rupees')

/** Text as it should be read: no ids, rupees in words, no symbols a voice would spell out. */
export function spoken(text: string): string {
  // R64 (D-42): a reply's list points are read as one sentence each ("I can help you: Find food… Change your cart…").
  const lines = text.replace(/:\s*\n\s*•\s*/g, ': ').replace(/\s*\n\s*•\s*/g, '. ').replace(/\s*\n\s*/g, '. ').replace(/\.\s*\./g, '.')
  return money(friendly(lines))
    .replace(/\s×\s/g, ' times ')
    .replace(/[“”"*_#•·]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const pick = (c: Choice, i: number) => (i + 1) + ', ' + c.name + (c.place ? ' from ' + c.place : '') + ', ' + c.price + ' rupees'

/** One turn's rows as one utterance (at most about 600 characters). Tool steps are not read. */
export function speakable(rows: readonly Row[]): string {
  const parts: string[] = []
  for (const row of rows) {
    if (row.type === 'text') {
      // The review card's own buttons give consent; a voice “yes” is not sent automatically (see voiceAction).
      parts.push(/^Reply yes to place/i.test(row.text) ? 'To place it, tap Place order, or tap Cancel.' : spoken(row.text))
      if (row.note) parts.push(spoken(row.note)) // R61: the menu-tag caution is read after the reply
    } else if (row.type === 'choices' && row.choices.length) {
      parts.push('Top picks: ' + row.choices.slice(0, 3).map(pick).join('. ') + '.')
    } else if (row.type === 'preview') {
      parts.push('Your order review: total ' + row.summary.total + ' rupees, about ' + row.summary.eta + ' minutes.')
    }
  }
  const all = parts.join(' ').replace(/\s+/g, ' ').trim()
  if (all.length <= 600) return all
  const cut = all.slice(0, 600)
  return cut.slice(0, Math.max(cut.lastIndexOf('. ') + 1, 400)).trim()
}

/** The minimal Web Speech surface used here (the DOM typings differ between browsers). */
export type Recognition = {
  lang: string, interimResults: boolean, continuous: boolean, maxAlternatives: number,
  onresult: ((e: {results: ArrayLike<{isFinal: boolean, 0: {transcript: string}}>}) => void) | null,
  onerror: ((e: {error: string}) => void) | null,
  onend: (() => void) | null,
  start(): void, stop(): void, abort(): void,
}
export type VoiceWindow = {SpeechRecognition?: new () => Recognition, webkitSpeechRecognition?: new () => Recognition}
export const recognitionCtor = (w: unknown) => (w as VoiceWindow).SpeechRecognition ?? (w as VoiceWindow).webkitSpeechRecognition

/** The few fields of a SpeechSynthesisVoice used to choose one. */
export type VoiceInfo = {name: string, lang: string, localService: boolean, default?: boolean}

// R49: the browser default often is the plainest, most robotic voice. Better ones are usually installed already:
// Apple's Enhanced/Premium/Siri voices, Google's Chrome voices, Microsoft's "Natural" voices, Android's TTS.
const NATURAL = /\b(?:natural|neural|enhanced|premium|siri|wavenet|studio)\b/i
const KNOWN_GOOD = /^(?:google\b|microsoft .*online|samantha|daniel|karen|moira|rishi|veena|lekha|heera|neerja|prabhat)/i
const ROBOTIC = /\b(?:espeak|compact|novelty|bad news|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|albert|fred|junior|ralph|bahh|deranged|hysterical)\b/i

/** The installed voices, or [] when the browser (or a test stub) has no getVoices or it throws: picking a voice
 *  must never stop a reply from being read, or break the page. */
export function installedVoices(synth: {getVoices?: () => readonly SpeechSynthesisVoice[]} | undefined): readonly SpeechSynthesisVoice[] {
  try { return typeof synth?.getVoices === 'function' ? synth.getVoices() ?? [] : [] } catch { return [] }
}

/** Picks the most natural English voice, preferring Indian English, then British, then any English. Null: use the default. */
export function bestVoice<V extends VoiceInfo>(voices: readonly V[]): V | null {
  let best: V | null = null, top = 0
  for (const v of voices) {
    const lang = v.lang.replace('_', '-').toLowerCase()
    if (!lang.startsWith('en') || ROBOTIC.test(v.name)) continue
    const score = (lang === 'en-in' ? 30 : lang === 'en-gb' ? 12 : lang === 'en-us' ? 10 : 6) +
      (NATURAL.test(v.name) ? 40 : KNOWN_GOOD.test(v.name) ? 20 : 0) + (v.localService ? 3 : 0) + (v.default ? 1 : 0)
    if (score > top) { top = score; best = v }
  }
  return best
}

// ---- R50: Genie's natural voice (Kokoro-82M, run in the browser; see naturalVoice.ts and public/voice/) ----

/** The one-time download, measured on 26 Dec 2026: model 92.4 MB + ONNX runtime 4.1 MB + kokoro-js 2.1 MB + voice 0.5 MB. */
export const NATURAL_DOWNLOAD_MB = 99
/** The model file alone, in bytes: the download bar measures against it (small config files finish first). */
export const NATURAL_MODEL_BYTES = 92_364_770
/** The model file the browser keeps in its "transformers-cache"; present means turning the voice on needs no download. */
export const NATURAL_MODEL_URL = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_quantized.onnx'

export type NaturalSupport = 'yes' | 'low-memory' | 'no'
type NaturalWindow = {Worker?: unknown, WebAssembly?: unknown, AudioContext?: unknown, crossOriginIsolated?: boolean,
  navigator?: {deviceMemory?: number}}

/** Whether to offer the natural voice. It needs a worker, WebAssembly and Web Audio, and the page's cross-origin
 *  isolation (threads: one thread was 1.6x slower than real time). It uses about 750 MB of memory while on, so devices
 *  that report under 4 GB keep the device voice. */
export function naturalSupport(w: NaturalWindow): NaturalSupport {
  if (!w.Worker || typeof w.WebAssembly !== 'object' || !w.AudioContext || w.crossOriginIsolated !== true) return 'no'
  const mem = w.navigator?.deviceMemory
  return typeof mem === 'number' && mem < 4 ? 'low-memory' : 'yes'
}

/** About how long a text takes to say, in characters: digits are read as words ("250": two hundred fifty). */
export const spokenLength = (text: string) => text.length + 6 * (text.match(/\d/g)?.length ?? 0)

/** The next piece of a reply to speak, at most max in spokenLength: cut at a sentence end, else a comma, else a space. */
export function takeChunk(text: string, max: number): [string, string] {
  const t = text.replace(/\s+/g, ' ').trim()
  if (spokenLength(t) <= max) return [t, '']
  let end = 0, weight = 0
  while (end < t.length && weight + (/\d/.test(t[end]) ? 7 : 1) <= max) { weight += /\d/.test(t[end]) ? 7 : 1; end++ }
  const head = t.slice(0, end + 1)
  const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '))
  const comma = head.lastIndexOf(', ')
  const space = head.lastIndexOf(' ')
  // A long enough sentence or clause first; then any sentence or clause end (a short whole phrase sounds better than
  // a phrase cut in the middle); then the last space.
  const cut = sentence >= end * 0.4 ? sentence + 1 : comma >= end * 0.4 ? comma + 1 : sentence > 0 ? sentence + 1 :
    comma > 0 ? comma + 1 : space > 0 ? space : Math.max(end, 1)
  return [t.slice(0, cut).trim(), t.slice(cut).trim()]
}

/** How long the next piece may be, so it is ready before the audio already queued runs out: the first piece is
 *  short so speech starts quickly; later ones grow with the queue, at this device's measured speed. */
/** queuedSec: audio already queued; msPerChar: this device's measured time per spokenLength unit; lastLen: the last piece's. */
export function nextChunkMax(queuedSec: number, msPerChar: number | null, lastLen = 0): number {
  if (!msPerChar) return 60
  // 70% of the queued time and at most 1.5x the last piece: speed varies from piece to piece.
  const fit = Math.floor(queuedSec * 1000 * 0.7 / msPerChar)
  return Math.max(30, Math.min(240, fit, lastLen ? Math.floor(lastLen * 1.5) : 240))
}

/** True when this device makes speech much slower than it plays (more than twice as long), so the voice would lag. */
export const tooSlow = (genMs: number, audioSec: number) => audioSec >= 1 && genMs > audioSec * 2000

// ---- R55: voice responses settings (designs A–D) ----

/** Reading speeds offered in voice settings; both voices use the same rate. */
export const VOICE_SPEEDS = [{label:'Slower', rate:0.85}, {label:'Normal', rate:1}, {label:'Faster', rate:1.2}] as const
export type VoicePrefs = {voice:'natural' | 'device', speed:number, offered:boolean}
export const VOICE_PREFS_KEY = 'genie.voice.v1'
export const DEFAULT_VOICE_PREFS: VoicePrefs = {voice:'natural', speed:1, offered:false}

/** This browser's stored choice. Anything unreadable falls back to the defaults (nothing is downloaded by default). */
export function readVoicePrefs(raw: string | null): VoicePrefs {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<VoicePrefs> | null
    if (!v || typeof v !== 'object') return DEFAULT_VOICE_PREFS
    return {voice:v.voice === 'device' ? 'device' : 'natural',
      speed:VOICE_SPEEDS.some(s => s.rate === v.speed) ? v.speed! : 1, offered:v.offered === true}
  } catch { return DEFAULT_VOICE_PREFS }
}

/** "0:04" for the playing strip. */
export const playClock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec))
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}
