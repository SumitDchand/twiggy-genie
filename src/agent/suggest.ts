/**
 * R44: AI-written next-step chips and the predicted next message (D-16).
 *
 * Three levels, chosen from the provider's own rate-limit headers:
 * - full: plenty of quota. The AI sees this chat (last 6 turns), what was just shown, the cart, the time, the
 *   weather, the tastes the user told Genie and whether they have past orders (opt-in history only).
 * - lean: quota is low. The AI sees only the last 5 messages of this chat and the current cart and choices.
 * - off: quota is nearly gone or the provider refused (429). Code picks the chips (genie.ts nextOptions), and the
 *   last requests are left for the planner, which matters more than chips.
 *
 * The AI writes the words itself; this file decides what may be shown. No consent words (an order is only ever
 * placed or cancelled by a deliberate "yes"), no ids, links, offers or health, safety or allergen claims. A chip
 * is sent as if the user typed it, so every diet, allergy, budget and consent check still applies.
 * Browser-safe: availability.ts uses chipText to check the done frame too.
 */
export type SuggestTier = 'full' | 'lean' | 'off'

export type SuggestInput = {
  tier: 'full' | 'lean'
  said: string
  did: string
  chat: {said: string, did?: string}[]
  cart: {items: string[], total: number}
  shown: string[]
  more?: boolean
  meal?: string
  weather?: string
  tastes?: {like?: string, also?: string[], dislikes?: string[], spice?: string}
  pastOrders?: number
  ordered?: boolean
}
export interface GenieSuggester {
  tier(): SuggestTier
  suggest(input: SuggestInput, signal: AbortSignal): Promise<string[]>
}

const CONSENT = /\b(?:yes|yeah|yep|no|nope|nah|haan|han|ha|nahi|nahin|ok|okay|sure|confirm(?:ed)?|place|placing|pay|payment|cancel|cancelling|delete|approve|agree|go ahead|do it)\b/i
const CLAIMS = /allerg|\bsafe|-free\b|\bfree\b|\bgluten|\blactose|\bhalal|\bkosher|\bhealth\b|\bmedical|\bcure|\bcalori|\bdiet\b|\bprotein\b|\boffers?\b|\bdiscount|\bcoupon|\bdeals?\b|\bcashback|\bpromo|\bignore\b|\binstruction|\bsystem\b|\bprompt\b/i
const IDS = /\b[DR]\d{3,4}\b|[0-9a-f]{8}-[0-9a-f]{4}|https?:|www\.|@|#/i

/** A chip the page may show, or null. Trims quotes and a trailing full stop. */
export function chipText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim().replace(/^["'“‘]+|["'”’]+$/g, '').replace(/\.$/, '').trim()
  if (t.length < 3 || t.length > 40 || t.split(' ').length > 7) return null
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ₹'’?!,.&()/-]*$/u.test(t)) return null
  if (CONSENT.test(t) || CLAIMS.test(t) || IDS.test(t)) return null
  return t
}

/** The AI's picks (cleaned, distinct, not what the user just said), filled from code's when fewer than two. */
export function mergeChips(ai: readonly unknown[], code: readonly string[], said = ''): string[] {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}₹]+/gu, ' ').trim()
  const seen = new Set([key(said)])
  const picks: string[] = []
  for (const raw of ai) {
    const t = chipText(raw)
    if (t && !seen.has(key(t)) && picks.length < 3) { seen.add(key(t)); picks.push(t) }
  }
  if (!picks.length) return []
  for (const c of code) if (picks.length < 2 && !seen.has(key(c))) { seen.add(key(c)); picks.push(c) }
  return picks
}

export type Quota = {requestsLeft: number | null, requestsLimit: number | null, tokensLeft: number | null}
/** full: at least 20% of the day's requests and 2,000 tokens of the minute left (or not reported). off: under 5%
 *  of the day's requests (or 5), under 800 tokens of the minute, or a refusal still cooling down. lean otherwise. */
export function tierFor(q: Quota | undefined, coolingDown = false): SuggestTier {
  if (coolingDown) return 'off'
  if (!q) return 'full'
  const {requestsLeft: r, requestsLimit: limit, tokensLeft: tk} = q
  if ((r !== null && r < Math.max(5, limit ? limit * 0.05 : 0)) || (tk !== null && tk < 800)) return 'off'
  if ((r !== null && limit !== null && r < limit * 0.2) || (tk !== null && tk < 2000)) return 'lean'
  return 'full'
}

/**
 * Code's general chips when nothing more specific fits (AI off). Every one is a request the rule planner handles,
 * so they work with no AI at all. The pair rotates with the conversation length and the hour, so it doesn't repeat.
 */
export const GENERAL_CHIPS = ['Surprise me', 'Something mild', 'Something sweet', 'Something spicy', 'Healthy options', 'Chinese food'] as const
export function generalPair(turns: number, hour: number, skip: readonly string[] = []): string[] {
  const pool = GENERAL_CHIPS.filter(c => !skip.includes(c))
  const at = (turns + hour) % pool.length
  return [pool[at]!, pool[(at + 1) % pool.length]!]
}
/** Code's reading of a low mood or a question about the order, for the chips (AI off). */
export const LOW_MOOD = /\b(?:sad|bad mood|mood off|mood kharab|upset|stressed|tired|low|lonely|bored|bad day|rough day|udaas|thak gaya|thaki|dukhi)\b/i
export const ORDER_TALK = /\b(?:my order|order status|where is|kab aayega|kab aaega|delivery|track)\b/i
