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

/** R33: one status card for the cart panel, highest priority first, or null when nothing needs attention.
 *  The headline and summary stay visible; details hold the full wording (nothing is dropped, only folded).
 *  Tone: alert = an allergy or an unknown saved restriction; caution = ordering paused or blocked; info = a question. */
export type PanelStatus = {tone:'alert'|'caution'|'info', label:string, title:string, summary:string, details:string[], profileLink?:true}

export const PANEL_TEXT = {
  allergyTitle:'Ordering paused · allergy',
  allergySummary:'Menu tags can’t confirm every ingredient or kitchen cross-contact, so Genie won’t suggest, add or order dishes.',
  profileTip:'To order anyway, tick “Order using menu allergen tags” in your delivery profile.',
  unknownTitle:'A saved restriction can’t be checked',
  unknownSummary:'Ordering is paused until you review it in your delivery profile.',
  questionTitle:'Genie asked you a question',
  unclearSummary:'Reply in chat with “nothing to avoid”, or tell Genie what to avoid. Ordering waits for your answer.',
  holdTitle:'Ordering paused in this chat',
  holdSummary:'Genie couldn’t check a requirement you mentioned, so it won’t guess. Start a new chat to clear it.',
  blockedTitle:'Some items can’t be ordered',
  capTitle:'Over your chat spending limit',
  checkoutTitle:'Checkout paused',
  checkoutSummary:'Review your cart and restrictions.',
} as const

export function panelStatus(cart:Cart, caps:Caps):PanelStatus|null {
  const {saved, chat, blockedItems} = cart.restrictions
  const notices = chatNotices(cart, caps)
  const extra = notices.lines.filter(line => line !== CHAT_NOTICE.scope)
  const allergy = allergyPause(cart, caps)
  if (allergy) {
    const tip = !saved.acknowledged && saved.allergens.length > 0 && !chat.allergens.length ? [PANEL_TEXT.profileTip] : []
    return {tone:'alert', label:'Allergy ordering pause', title:PANEL_TEXT.allergyTitle, summary:PANEL_TEXT.allergySummary,
      details:[...allergy, ...extra.filter(line => !allergy.includes(line)), ...tip], ...(tip.length ? {profileLink:true as const} : {})}
  }
  if (saved.unknown)
    return {tone:'alert', label:'Unchecked saved restriction', title:PANEL_TEXT.unknownTitle, summary:PANEL_TEXT.unknownSummary, details:[], profileLink:true}
  if (caps.chat && chat.clarifyRequest)
    return {tone:'info', label:'Question from Genie', title:PANEL_TEXT.questionTitle, summary:PANEL_TEXT.unclearSummary, details:[]}
  if (notices.clarify)
    return {tone:'info', label:'Question from Genie', title:PANEL_TEXT.questionTitle,
      summary:'For “' + notices.clarify + '”, reply “food only” to search or “avoid” followed by the ingredient. Your existing restrictions stay active.', details:[]}
  if (chat.unverified)
    return {tone:'caution', label:'Chat ordering pause', title:PANEL_TEXT.holdTitle, summary:PANEL_TEXT.holdSummary, details:extra}
  const names = blockedItems.map(id => cart.items.find(i => i.dish_id === id)?.name ?? id)
  if (names.length)
    return {tone:'caution', label:'Blocked items', title:PANEL_TEXT.blockedTitle, summary:names.join(', ') + ' — remove ' + (names.length === 1 ? 'it' : 'them') + ' to check out.', details:[]}
  if (chat.cap !== null && cart.total > chat.cap)
    return {tone:'caution', label:'Over chat limit', title:PANEL_TEXT.capTitle,
      summary:chat.cap < 0 ? 'No order fits this limit.' : 'Reduce your cart by ₹' + (cart.total - chat.cap).toLocaleString('en-IN') + ' to check out.', details:[]}
  if (cart.blocked) return {tone:'caution', label:'Checkout pause', title:PANEL_TEXT.checkoutTitle, summary:PANEL_TEXT.checkoutSummary, details:[]}
  return null
}
