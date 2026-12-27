// Genie page view state (Claude, R15 A-R1; R17 CX-29). Pure transitions plus one bounded request helper, so the
// page's failure handling is testable without a browser.
// - A message turn that fails in any way (stream cut, lost cart read, gateway 5xx/4xx, client deadline) may already
//   have changed the cart or placed an order. Keep only this turn's streamed rows, drop the unverified cart, warn,
//   and leave chat disabled until a resync. Nothing is retried.
// - Account-level outcomes, and an account change announced on SESSION_CHANNEL, clear everything. A result from a
//   request that started before the change is dropped, so rows from another session never appear.
import type {Cart, Event, Summary} from '../../../src/agent/contract.ts'
import type {Allergen, Diet} from '../../../src/domain/types.ts'
import {readChat, type Availability, type Update} from '../../../src/agent/availability.ts'
import {budgetReached} from '../group/live.ts'

/** Server-backed facts behind a preview. Never a safety claim; see checkLines. */
export type Checks = {diet:Diet, allergens:Allergen[], chatOnly:boolean, guestDiet?:number}
type Preview = Extract<Event, {type:'preview'}>
export type Row = Exclude<Event, {type:'done'|'cart'|'preview'}> | (Preview & {checks:Checks|null}) | {type:'user', text:string, label?:string}
  /** R58: a friend's change to a shared group cart ("Aman added Veg Manchurian."), added by the page, never by Genie. */
  | {type:'group', text:string}
  /** R59: the person pressed Stop. synced: the cart was re-read from the server afterwards (null while it is being re-read). */
  | {type:'stopped', synced:boolean|null}
  /** R63: a short line the page adds after a quiet cart or budget change that matters (crossing the budget, or an open
   *  review that no longer applies). closes: the review above it can no longer be placed. */
  | {type:'note', text:string, closes?:true}
export type Warning = 'uncertain'|'reloaded'|'profile'
/** from: index of this turn's first row. turnCart: the cart streamed in this turn, if any. */
export type Shown = {rows:Row[], cart:Cart|null, warning:Warning|null, from:number, turnCart:Cart|null}
export type {Update}

export const WARNINGS:Record<Warning, string> = {
  uncertain:'Genie couldn’t confirm the result of your last message. It may already have taken effect, including a cart change or an order. Chat is paused until you refresh. Check your cart and orders before repeating anything. Nothing was retried.',
  reloaded:'Cart reloaded. Your last message may have completed before the connection failed. Check your cart and orders before repeating it.',
  profile:'Your delivery profile was saved in another tab. Earlier results here were cleared and your cart is reloading. If you sent a message just before, check your cart and orders before repeating it.',
}
export const empty:Shown = {rows:[], cart:null, warning:null, from:0, turnCart:null}
/** The account page posts here after a confirmed sign-in, sign-up or sign-out (../session.ts). */
export {SESSION_CHANNEL} from '../session.ts'
/** Client bounds. The chat route aborts its own work at 45 s. */
export const DEADLINE = {message:60_000, sync:20_000}

/** A user message is shown at once. A sync starts from a blank transcript and cart. */
export function begin(s:Shown, message:string, label?:string):Shown {
  if (!message) return {...s, rows:[], cart:null, from:0, turnCart:null}
  const rows = [...s.rows.slice(-90), {type:'user' as const, text:message, ...(label && label !== message ? {label} : {})}]
  return {...s, rows, from:rows.length - 1, turnCart:null}
}

const same = (a:unknown, b:unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * A successful preview_order means the server found no blocked line: no conflict with the saved diet, no listed
 * allergen tag matching a saved allergen, no unsupported saved allergen (src/domain/checkout.ts cartBlock), and the
 * total within any max_total sent. The values come from this turn's server cart, and only if that cart matches the
 * preview exactly. Anything less gives null, and the page says the details are unavailable.
 */
export function checksFor(cart:Cart|null, summary:Summary):Checks|null {
  if (!cart || cart.blocked || cart.restrictions.saved.unknown || cart.restrictions.blockedItems.length) return null
  if (cart.total !== summary.total || !same(cart.items, summary.items)) return null
  const {saved, chat} = cart.restrictions
  const guests = cart.restrictions.guestDiet?.length ?? 0
  return {diet:saved.diet, allergens:[...saved.allergens],
    chatOnly:chat.diets.length > 0 || chat.allergens.length > 0 || chat.etaMinutes !== undefined, ...(guests ? {guestDiet:guests} : {})}
}

const diets:Record<Diet, string> = {veg:'vegetarian', nonveg:'non-vegetarian', eggetarian:'eggetarian', jain:'Jain'}

/** Wording for the preview. States what was checked and its limits; never “safe”. */
export function checkLines(checks:Checks|null):string[] {
  const limit = 'Allergen tags come from the menu and may be incomplete. A dish with no tags may still contain allergens, and tags cannot verify kitchen cross-contact.'
  if (!checks) return ['Restriction check details aren’t available for this review.', limit]
  return [
    // R59: in a group order a guest's dish is held to that guest's diet; the line says so instead of claiming it fits yours.
    checks.guestDiet ? 'Checked by the server for this review: your own dishes fit your saved diet (' + diets[checks.diet] + '). ' +
      (checks.guestDiet === 1 ? '1 dish your group added is' : checks.guestDiet + ' dishes your group added are') +
      ' outside it, allowed because the person who added it is checked against their own saved diet.'
      : 'Checked by the server for this review: no item conflicts with your saved diet (' + diets[checks.diet] + ').',
    checks.allergens.length ? 'No item has a menu tag for your saved allergens: ' + checks.allergens.map(a => a.replaceAll('_', ' ')).join(', ') + '.'
      : 'You have no saved allergens, so no allergen tags were checked.',
    ...(checks.chatOnly ? ['Limits you gave only in this chat are applied by Genie, not by this server check.'] : []),
    limit,
  ]
}

/** Stream events in order. A finished trace replaces its own “calling” row. */
export function receive(s:Shown, event:Update):Shown {
  if (event.type === 'cart') return {...s, cart:event.cart, turnCart:event.cart}
  if (event.type === 'preview') return {...s, rows:[...s.rows, {...event, checks:checksFor(s.turnCart, event.summary)}]}
  // An empty search (for example before a not-on-menu fallback) has nothing to show: draw no empty card list.
  if (event.type === 'choices' && !event.choices.length) return s
  const last = s.rows.at(-1)
  if (event.type === 'trace' && last?.type === 'trace' && last.status === 'calling' && last.tool === event.tool)
    return {...s, rows:[...s.rows.slice(0, -1), event]}
  return {...s, rows:[...s.rows, event]}
}

/** Account-level outcomes: another person or session may now be in this tab. */
const reset = new Set<Availability['kind']>(['signedOut', 'origin', 'stale'])

export function settle(s:Shown, message:string, result:Availability):Shown {
  if (result.kind === 'ready') return {...s, warning:message ? null : s.warning === 'uncertain' ? 'reloaded' : s.warning}
  if (reset.has(result.kind)) return empty
  // Any other failure on a message is ambiguous: a gateway error or deadline cannot prove nothing ran.
  // Keep only this turn's rows (its outcome, if streamed); earlier rows and the cart are dropped.
  if (message) return {...empty, rows:s.rows.slice(s.from), warning:'uncertain'}
  // A failed read-only sync: show no transcript, keep any open warning.
  return {...empty, warning:s.warning}
}

/** An account change elsewhere: forget everything shown for the previous session. */
export const accountChanged = ():Shown => empty
/** Same account, new profile version: drop every result computed for the old profile and say why (R25). */
export const profileChanged = ():Shown => ({...empty, warning:'profile'})

/**
 * One request at a time, per session epoch. begin() returns null while a request is in flight; otherwise a turn
 * whose current() stays true only until the next change(). change() (an account change or unmount) aborts the
 * in-flight request and orphans it, so it can never display its result or events, and frees the next begin().
 */
export function sessionGuard() {
  let epoch = 0
  let active:AbortController|null = null
  return {
    begin() {
      if (active) return null
      const mine = epoch, controller = new AbortController()
      active = controller
      return {signal:controller.signal, current:() => epoch === mine,
        end() { if (active === controller) active = null }}
    },
    change() { epoch++; active?.abort(); active = null },
    /**
     * R59: Stop. Aborts only the request in flight (its late events are never shown, as for any aborted request); the
     * epoch stays, so the page can resync in the same session. Whatever the server already committed stays committed.
     */
    stop() { if (!active) return false; active.abort(); return true },
  }
}

/** R59: what the page says after Stop. It never claims that something already done was undone. */
export function stoppedText(synced:boolean|null) {
  const stands = 'Anything Genie had already finished, such as a cart change or an order, still stands'
  if (synced === null) return 'Stopped. ' + stands + '. Checking your cart…'
  return synced ? 'Stopped. ' + stands + ': your cart shows the latest from the server, and Orders lists any order.'
    : 'Stopped. ' + stands + '. Your cart couldn’t be re-read: refresh it before continuing, and check Orders.'
}

/**
 * R59: the rows after Stop. This turn's rows stay (what streamed before Stop is real); a step still marked as running is
 * shown as not confirmed, since it may or may not have finished; the stop note is added once.
 */
export function stopped(s:Shown):Shown {
  const rows = s.rows.map(r => r.type === 'trace' && r.status === 'calling' ? {...r, status:'unknown' as const} : r)
  return {...s, rows:[...rows, {type:'stopped', synced:null}], turnCart:null}
}
/** R59: the outcome of the resync after Stop, on the latest stop note. */
export function stopSynced(s:Shown, synced:boolean):Shown {
  const at = s.rows.findLastIndex(r => r.type === 'stopped')
  if (at < 0) return s
  return {...s, rows:s.rows.map((r, i) => i === at ? {type:'stopped', synced} : r)}
}

type Request = {
  fetch:typeof fetch, message:string, cursor:string, signal:AbortSignal,
  deadlineMs:number, current:()=>boolean, receive:(event:Update)=>void,
  /** R59: the review page's own "Review order" button (sent only with the exact checkout command). */
  from?:'review',
}
/**
 * One bounded chat request. Returns null if the caller aborted it or the session changed (current() false):
 * the caller must not display its result. A deadline settles as “interrupted”, never as a retry.
 */
export async function request(o:Request):Promise<Availability|null> {
  const deadline = new AbortController()
  let late = false
  const timer = setTimeout(() => { late = true; deadline.abort() }, o.deadlineMs)
  const signal = AbortSignal.any([o.signal, deadline.signal])
  let stop!:()=>void
  const stopped = new Promise<Availability>(resolve => {
    stop = () => resolve({kind:'interrupted', ready:null})
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, {once:true})
  })
  let result:Availability
  try {
    result = await Promise.race([stopped, (async () => {
      const response = await o.fetch('/api/chat', {method:'POST', redirect:'error', cache:'no-store',
        body:new URLSearchParams({message:o.message, cursor:o.cursor, ...(o.from ? {from:o.from} : {})}), signal})
      return readChat(response, event => { if (!signal.aborted && o.current()) o.receive(event) })
    })()])
  } catch {
    result = {kind:'interrupted', ready:null}
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    deadline.abort() // releases a stalled body reader once the result is known
  }
  if (o.signal.aborted || !o.current()) return null
  return late ? {kind:'interrupted', ready:null} : result
}

/** R37: the review card's plain closing note, `left` whole minutes after counting down. "only" at ten minutes or less. */
export const URGENT_MINUTES = 10
export function closingText(c:{restaurant:string,at:string}, left:number) {
  if (left<=0) return c.restaurant+'’s listed closing time, '+c.at+', has passed'
  return c.restaurant+' closes at '+c.at+' · '+(left<=URGENT_MINUTES?'only ':'')+left+(left===1?' minute':' minutes')+' left'
}

/*
 * R41 presentation. Internal identifiers (dish D0801, restaurant R033, order UUIDs) stay in the data, the commands
 * and the server's text; customers see names instead. These helpers only change what is drawn.
 */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

/**
 * Genie's reply without internal ids: "Order <uuid> placed for ₹415." → "Order placed for ₹415.", "Your last order
 * (<uuid>) from X" → "Your last order from X", "Order <uuid> from X is preparing" → "Your order from X is preparing",
 * "Paneer Tikka (D0801)" → "Paneer Tikka". An id the user typed themselves (lower-case "order <uuid>") is left alone.
 */
export function friendly(text:string):string {
  return text
    .replace(new RegExp('\\bOrder ' + UUID + ' placed', 'g'), 'Order placed')
    .replace(new RegExp('\\bOrder ' + UUID + '\\b', 'g'), 'Your order')
    .replace(new RegExp(' ?\\(' + UUID + '\\)', 'g'), '')
    .replace(/ ?\((?:D\d{4}|R\d{3})\)/g, '')
}

/** R64 (D-42): a reply split into paragraphs and lists. Lines that start with "• " are list points; consecutive
 *  points form one list. A reply without line breaks is one paragraph, as before. */
export type ReplyBlock = {kind:'p', text:string} | {kind:'ul', items:string[]}
export function replyBlocks(text:string):ReplyBlock[] {
  const out:ReplyBlock[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const point = /^•\s*(.+)$/.exec(line)
    const last = out.at(-1)
    if (point && last?.kind === 'ul') last.items.push(point[1])
    else if (point) out.push({kind:'ul', items:[point[1]]})
    else out.push({kind:'p', text:line})
  }
  return out
}

/** A button's command, shown as what the person meant: "add 1 D0801" → "Add Dal Makhani". */
export function commandLabel(command:string, names:ReadonlyMap<string, string>):string|undefined {
  const name = (id:string) => names.get(id.toUpperCase())
  let m = /^add 1 (D\d{4})$/i.exec(command)
  if (m && name(m[1])) return 'Add ' + name(m[1])
  m = /^set (D\d{4}) to (\d+)$/i.exec(command)
  if (m && name(m[1])) return name(m[1]) + ' × ' + m[2]
  m = /^remove (D\d{4})$/i.exec(command)
  if (m && name(m[1])) return 'Remove ' + name(m[1])
  return ({'use order history':'Turn on order history', 'stop using order history':'Turn off order history',
    'reset tastes':'Reset my likes and spice level', 'yes':'Yes, place the order', 'no':'No, cancel'} as Record<string, string>)[command]
}

export type TraceRow = Extract<Row, {type:'trace'}>
export type Item = {kind:'activity', key:number, steps:TraceRow[]} | {kind:'row', key:number, row:Row}
/** Consecutive tool steps become one activity block; every other row is drawn as it is. */
export function groupRows(rows:readonly Row[]):Item[] {
  const items:Item[] = []
  rows.forEach((row, key) => {
    const last = items.at(-1)
    if (row.type === 'trace' && last?.kind === 'activity') last.steps.push(row)
    else if (row.type === 'trace') items.push({kind:'activity', key, steps:[row]})
    else items.push({kind:'row', key, row})
  })
  return items
}

/** Human wording for each real MCP tool, while running and when finished. Only tools that actually ran appear. */
export const STEP_TEXT:Record<TraceRow['tool'], {running:string, done:string, refused:string}> = {
  search_restaurants:{running:'Searching restaurants', done:'Searched restaurants', refused:'Search declined'},
  get_menu:{running:'Opening the menu', done:'Opened the menu', refused:'Menu not available'},
  add_to_cart:{running:'Updating your cart', done:'Updated your cart', refused:'Cart not changed'},
  view_cart:{running:'Checking your cart', done:'Checked your cart', refused:'Cart not available'},
  preview_order:{running:'Preparing your order review', done:'Prepared your order review', refused:'Review not prepared'},
  place_order:{running:'Placing your order', done:'Placed your order', refused:'Order not placed'},
  track_order:{running:'Checking order status', done:'Checked order status', refused:'Status not available'},
  cancel_order:{running:'Cancelling the order', done:'Cancelled the order', refused:'Order not cancelled'},
}
export function stepText(step:TraceRow):string {
  const t = STEP_TEXT[step.tool]
  if (!t) return step.tool
  return step.status === 'calling' ? t.running : step.status === 'ok' ? t.done : step.status === 'refused' ? t.refused : t.running + ': not confirmed'
}

// R63: cart + and − and the budget's Apply change the cart without a chat turn on screen. The server still runs the same
// exact command ("set D#### to N", "remove D####") or the read-only sync, with every check; the page shows only the
// cart, unless the turn needs the person: a question (an approval waiting for yes or no), a refusal, a review, an order
// or anything else unexpected. Then the turn is shown like a typed message, so nothing the server said is hidden.

/** The turn changed only the cart, as asked, and asked nothing. want: the expected cart (null: any). */
export function calmTurn(events:readonly Update[], result:Availability, want:((cart:Cart|null) => boolean)|null):boolean {
  if (result.kind !== 'ready') return false
  if (events.some(e => e.type === 'preview' || e.type === 'choices' || e.type === 'order' || (e.type === 'trace' && (e.status === 'refused' || e.status === 'unknown')))) return false // 'calling' precedes each 'ok'
  const next = result.ready.next ?? []
  if (next.includes('Yes') && next.includes('No')) return false // an approval is waiting: it must be seen
  const cart = events.findLast(e => e.type === 'cart')
  if (want && (!cart || cart.type !== 'cart' || !want(cart.cart))) return false
  return true
}

/** The cart holds this dish at this quantity (0: not in the cart). */
export const holds = (dish:string, quantity:number) => (cart:Cart|null) =>
  !!cart && (cart.items.find(i => i.dish_id === dish)?.quantity ?? 0) === quantity

const rupees = (n:number) => '₹' + n.toLocaleString('en-IN')

/** The lines worth a chat entry after a quiet change: a review it closed, and a cart that has just reached the budget. */
export function cartNotes(before:Cart|null, after:Cart|null, reviewOpen:boolean, why:'cart'|'budget'):Row[] {
  const notes:Row[] = []
  if (reviewOpen) notes.push({type:'note', closes:true, text:why === 'budget'
    ? 'Your budget changed, so the order review above no longer applies. Review the order again before placing it.'
    : 'Your cart changed, so the order review above no longer applies. Review the new cart before placing it.'})
  if (why === 'cart' && before && after && !budgetReached(before.total, before.budget) && budgetReached(after.total, after.budget))
    notes.push({type:'note', text:after.total > after.budget
      ? 'Your cart is now ' + rupees(after.total) + ', ' + rupees(after.total - after.budget) + ' over your ' + rupees(after.budget) + ' budget. Lower a quantity, or raise the budget with + in the cart.'
      : 'Your cart is now ' + rupees(after.total) + ', your whole ' + rupees(after.budget) + ' budget.'})
  return notes
}

/** What a screen reader hears once a quiet change is confirmed (the cart's status line). */
export function cartSaid(cart:Cart|null, dish:string, name:string):string {
  if (!cart) return ''
  const line = cart.items.find(i => i.dish_id === dish)
  const total = cart.items.length ? 'Cart total ' + rupees(cart.total) + '.' : 'Your cart is empty.'
  return (line ? name + ': ' + line.quantity + '. ' : name + ' removed. ') + total + (budgetReached(cart.total, cart.budget) ? ' Budget reached.' : '')
}
