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

/** Server-backed facts behind a preview. Never a safety claim; see checkLines. */
export type Checks = {diet:Diet, allergens:Allergen[], cap:number|null, chatOnly:boolean}
type Preview = Extract<Event, {type:'preview'}>
export type Row = Exclude<Event, {type:'done'|'cart'|'preview'}> | (Preview & {checks:Checks|null}) | {type:'user', text:string}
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
export function begin(s:Shown, message:string):Shown {
  if (!message) return {...s, rows:[], cart:null, from:0, turnCart:null}
  const rows = [...s.rows.slice(-90), {type:'user' as const, text:message}]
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
  return {diet:saved.diet, allergens:[...saved.allergens], cap:chat.cap,
    chatOnly:chat.diets.length > 0 || chat.allergens.length > 0 || chat.etaMinutes !== undefined}
}

const diets:Record<Diet, string> = {veg:'vegetarian', nonveg:'non-vegetarian', eggetarian:'eggetarian', jain:'Jain'}
const money = (n:number) => '₹' + n.toLocaleString('en-IN')

/** Wording for the preview. States what was checked and its limits; never “safe”. */
export function checkLines(checks:Checks|null):string[] {
  const limit = 'Allergen tags come from the menu and may be incomplete. A dish with no tags may still contain allergens, and tags cannot verify kitchen cross-contact.'
  if (!checks) return ['Restriction check details aren’t available for this review.', limit]
  return [
    'Checked by the server for this review: no item conflicts with your saved diet (' + diets[checks.diet] + ').',
    checks.allergens.length ? 'No item has a menu tag for your saved allergens: ' + checks.allergens.map(a => a.replaceAll('_', ' ')).join(', ') + '.'
      : 'You have no saved allergens, so no allergen tags were checked.',
    ...(checks.cap !== null ? ['The total is within your ' + money(checks.cap) + ' limit.'] : []),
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
  }
}

type Request = {
  fetch:typeof fetch, message:string, cursor:string, signal:AbortSignal,
  deadlineMs:number, current:()=>boolean, receive:(event:Update)=>void,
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
        body:new URLSearchParams({message:o.message, cursor:o.cursor}), signal})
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
