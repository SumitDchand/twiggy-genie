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
  return money(friendly(text))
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

/** Picks the most natural English voice, preferring Indian English, then British, then any English. Null: use the default. */
/** The installed voices, or [] when the browser (or a test stub) has no getVoices or it throws: picking a voice
 *  must never stop a reply from being read, or break the page. */
export function installedVoices(synth: {getVoices?: () => readonly SpeechSynthesisVoice[]} | undefined): readonly SpeechSynthesisVoice[] {
  try { return typeof synth?.getVoices === 'function' ? synth.getVoices() ?? [] : [] } catch { return [] }
}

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
