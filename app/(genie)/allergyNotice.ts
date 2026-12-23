// U1 + R23 fixes (UI only): wording for the conservative allergy ordering pause (CX-34) and chat-hold notices.
// The server decides the pause: the Genie allergy note shows only when the cart view is already marked blocked.
// No wording says a dish is free of an allergen, that tags are complete, or promises an action the session lacks.
import type {Cart} from '../../src/agent/contract.ts'

/** What this session can do: chat needs a model; tracking needs the checkout tools (src/agent/genie.ts:99). */
export type Caps = {chat:boolean, checkout:boolean}

export const ALLERGY_PAUSE = {
  reason:'Ordering is paused because an allergy is set. Menu allergen tags may be incomplete and cannot confirm every ingredient or kitchen cross-contact, so Genie won’t suggest, add or order dishes while it applies.',
  saved:'Ordering is paused while an allergy is saved. Menu allergen tags may be incomplete and cannot confirm every ingredient or kitchen cross-contact, so Genie won’t suggest, add or order dishes. Keep every allergy you need saved. To order anyway, tick “Order using menu allergen tags” below.',
  // R32: shown after the user saved the acknowledgement.
  acknowledged:'Tag-based ordering is on. Genie offers only dishes whose menu tags list none of your allergens. Tags can be incomplete and don’t cover kitchen cross-contact, so check with the restaurant when it matters.',
} as const

/** R32: a one-line reminder on the Genie page while tag-based ordering is on. */
export function tagNotice(cart:Cart|null):string|null {
  const saved = cart?.restrictions.saved
  return saved?.acknowledged && saved.allergens.length
    ? 'Showing only dishes whose menu tags don’t list '+saved.allergens.join(', ')+'. Tags can be incomplete and don’t cover kitchen cross-contact.'
    : null
}

export const CHAT_NOTICE = {
  readOnly:'Your cart is read-only here.',
  remove:'In chat, you can still ask Genie to remove items.',
  removeOrTrack:'In chat, you can still ask Genie to remove items or track an existing order.',
  unverified:'I couldn’t verify a restriction in this chat. Ordering is paused for this session.',
  mixed:'Some restrictions in this chat may not be checkable, and other restrictions may also apply. Ordering is paused for this session.',
  scope:'Restrictions mentioned in chat apply only to this conversation and are not saved automatically. Save allergies in your delivery profile for other sessions.',
} as const

const actions = (caps:Caps) => !caps.chat ? CHAT_NOTICE.readOnly : caps.checkout ? CHAT_NOTICE.removeOrTrack : CHAT_NOTICE.remove

/** True only when the server marked the cart blocked and a recognised chat allergen, or a saved allergen without
 *  the R32 tag-based ordering acknowledgement, is active. */
export const allergyActive = (cart:Cart|null) =>
  !!cart?.blocked && ((cart.restrictions.saved.allergens.length > 0 && !cart.restrictions.saved.acknowledged) ||
    cart.restrictions.chat.allergens.length > 0)

/** Genie allergy note lines, or null. */
export function allergyPause(cart:Cart|null, caps:Caps):string[]|null {
  return allergyActive(cart) ? [ALLERGY_PAUSE.reason, actions(caps)] : null
}

/** True when the "In this chat" block has anything to show. */
export function hasChatRestrictions(cart:Cart) {
  const {chat} = cart.restrictions
  return chat.diets.length > 0 || chat.allergens.length > 0 || chat.unverified || chat.cap !== null || chat.etaMinutes !== undefined
}

/** Warning lines for the "In this chat" block. A food clarification (which invites a search) is offered only
 *  when chat works and no allergy pause or unknown saved restriction would refuse that search. */
export function chatNotices(cart:Cart, caps:Caps):{clarify:string|null, lines:string[]} {
  const {saved, chat} = cart.restrictions
  if (!hasChatRestrictions(cart)) return {clarify:null, lines:[]}
  const paused = allergyActive(cart)
  const clarify = caps.chat && chat.clarifyFood && !saved.unknown && !paused ? chat.clarifyFood : null
  const lines:string[] = []
  if (!clarify && chat.unverified) {
    lines.push(chat.allergens.length ? CHAT_NOTICE.mixed : CHAT_NOTICE.unverified)
    if (!paused) lines.push(actions(caps))
  }
  lines.push(CHAT_NOTICE.scope)
  return {clarify, lines}
}

/** Account page notice for a saved recognised allergy (unrecognised labels keep their existing alert). */
export function accountAllergyNotice(allergens:readonly string[], unsupported:readonly string[], acknowledged = false):string|null {
  if (!allergens.some(a => !unsupported.includes(a))) return null
  return acknowledged && !unsupported.length ? ALLERGY_PAUSE.acknowledged : ALLERGY_PAUSE.saved
}
