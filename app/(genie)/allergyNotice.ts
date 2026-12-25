// U1 + R23 fixes (UI only): wording for allergy notices and chat-hold notices. R46 (D-17, owner rule): a recognised
// allergy no longer pauses ordering; dishes whose menu tags list it are left out and Genie asks once per chat.
// No wording says a dish is free of an allergen, that tags are complete, or promises an action the session lacks.
import type {Cart} from '../../src/agent/contract.ts'

/** What this session can do: chat needs a model; tracking needs the checkout tools (src/agent/genie.ts:99). */
export type Caps = {chat:boolean, checkout:boolean}

export const ALLERGY_PAUSE = {
  // R46: the one remaining allergy pause: a saved label the menu tags can't check, alongside any allergy said in chat.
  reason:'Ordering is paused because your profile lists an allergy the menu’s allergen tags can’t check. Menu tags may be incomplete and cannot confirm every ingredient or kitchen cross-contact, so Genie won’t suggest, add or order dishes until you review it.',
  // R46: shown for a saved, recognised allergy.
  saved:'Genie leaves out dishes whose menu tags list your allergens and asks once per chat before adding a dish, because tags can be incomplete and can’t confirm every ingredient or kitchen cross-contact. Keep every allergy you need saved.',
  // R32/R46: shown after the user saved "don't ask me in each chat".
  acknowledged:'Genie leaves out dishes whose menu tags list your allergens, without asking in each chat. Tags can be incomplete and don’t cover kitchen cross-contact, so check with the restaurant when it matters.',
} as const

/** R32/R46: a one-line reminder on the Genie page while the menu-tag rule applies (saved or chat-stated allergens). */
export function tagNotice(cart:Cart|null):string|null {
  const r = cart?.restrictions
  if (!r || r.saved.unknown) return null
  const list = [...new Set([...r.saved.allergens, ...(r.chat.unverified ? [] : r.chat.allergens)])].map(a => a.replaceAll('_', ' '))
  return list.length
    ? 'Showing only dishes whose menu tags don’t list '+list.join(', ')+'. Tags can be incomplete and don’t cover kitchen cross-contact.'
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

/** R46: true only while a chat allergen is paused, which happens only alongside an unrecognised saved label (the
 *  recognised ones follow the menu-tag rule; see src/agent/safety.ts coverAllergens). */
export const allergyActive = (cart:Cart|null) =>
  !!cart?.blocked && cart.restrictions.saved.unknown && cart.restrictions.chat.allergens.length > 0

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
  allergySummary:'A saved allergy can’t be checked against menu tags, which also can’t confirm every ingredient or kitchen cross-contact, so Genie won’t suggest, add or order dishes.',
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
    return {tone:'alert', label:'Allergy ordering pause', title:PANEL_TEXT.allergyTitle, summary:PANEL_TEXT.allergySummary,
      details:[...allergy, ...extra.filter(line => !allergy.includes(line))], profileLink:true}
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
