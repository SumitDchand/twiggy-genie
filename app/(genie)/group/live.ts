// R58: pure helpers for the live group-order view (host's Genie cart and the shared /group page): the budget state
// and its inline increase, and the activity derived from two successive server views.
import type {GroupAdd, GroupPerson, GroupView} from '../../../src/domain/group.ts'

/** Both pages re-read the group every 3 s while visible (short polling with a version check: see D-32). */
export const GROUP_POLL_MS = 3000

/**
 * R59: what a group read's HTTP status means for a page that may already show the group. Only a definite answer
 * replaces it: signed out, or the link is gone (closed, cancelled, invalid). A dropped connection, a timeout or a busy
 * server (0, 408, 429, 5xx) is "transient": the last view stays on screen, marked as not up to date, and is re-read.
 */
export type PollOutcome = 'ok' | 'signedOut' | 'gone' | 'transient'
export function pollOutcome(status:number):PollOutcome {
  if (status === 200) return 'ok'
  if (status === 401) return 'signedOut'
  if (status === 0 || status === 408 || status === 429 || status >= 500) return 'transient'
  return 'gone'
}
/**
 * R59: what the /group page does with a read: show it, keep the view it has (marked as reconnecting), keep trying
 * with a "retrying" panel when it has none yet, or replace it with the signed-out or "link no longer works" panel.
 */
export const groupPageStep = (hasView:boolean, outcome:PollOutcome) =>
  outcome === 'ok' ? 'show' : outcome === 'transient' ? (hasView ? 'keep' : 'retrying') : outcome
/** R59: after failed reads, wait 3 s, 6 s, 12 s, then 20 s between tries (never faster than the normal poll). */
export const POLL_BACKOFF_MAX_MS = 20_000
export const pollDelay = (failures:number) => failures <= 0 ? GROUP_POLL_MS : Math.min(GROUP_POLL_MS * 2 ** (failures - 1), POLL_BACKOFF_MAX_MS)
/** R59: a group read that takes longer than this counts as a failed (transient) read; the next one is not started before. */
export const GROUP_READ_TIMEOUT_MS = 15_000
/** R59: the quiet line shown while the last good view stays on screen. */
export function staleText(seenAt:number, failures:number) {
  const at = new Date(seenAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', second:'2-digit'})
  return (failures > 1 ? 'Still reconnecting' : 'Reconnecting') + '… showing the group order as of ' + at + '. Nothing you see here was changed.'
}

type Timers = {every:(f:() => void, ms:number) => unknown, cancel:(id:unknown) => void, now:() => number}
const realTimers:Timers = {every:(f, ms) => setInterval(f, ms), cancel:id => clearInterval(id as ReturnType<typeof setInterval>), now:() => Date.now()}
/**
 * R59: both group pages' polling. `read` runs at once, then about every 3 s while `visible()`, never two at a time:
 * a read still waiting when the next is due is not overlapped. After failed (transient) reads the gap grows
 * (pollDelay). `now()` reads at once (coming back to the tab), still never overlapping one already running.
 */
export function startPolling(read:() => Promise<PollOutcome>, visible:() => boolean, timers:Timers = realTimers) {
  let live = true, running = false, failures = 0, wait = 0
  const tick = async (force = false) => {
    if (!live || running || !visible() || (!force && timers.now() < wait)) return
    running = true
    // Counted from when this read started, so a 1 s read still polls every 3 s (not every 3 s after it ends).
    const started = timers.now()
    let outcome:PollOutcome = 'transient'
    try { outcome = await read() } catch { outcome = 'transient' } finally { running = false }
    failures = outcome === 'transient' ? failures + 1 : 0
    wait = started + pollDelay(failures) - 500
  }
  void tick(true)
  const id = timers.every(() => void tick(), GROUP_POLL_MS)
  return {now:() => tick(true), stop:() => { live = false; timers.cancel(id) }, failures:() => failures}
}

/** "Budget reached" shows once a non-empty cart is at or above the budget that applies to it (the host's saved one). */
export const budgetReached = (total:number, budget:number) => total > 0 && total >= budget
/** A starting figure for "Increase budget": the next ₹500 step above both the total and the budget. */
export const suggestedBudget = (total:number, budget:number) => (Math.floor(Math.max(total, budget) / 500) + 1) * 500
export const BUDGET_MAX = 9_999_999

/** The group's name rule (src/domain/group.ts NAME): a letter or digit first, then letters, digits, spaces, . ' - (≤30). */
const GROUP_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,29}$/u
/**
 * A display name for the group from what the host typed before or their login ("asha_k" → "Asha k"). Empty when
 * nothing fits the rule: the server then shows "Host", and creating the link never fails over a name.
 */
export function groupName(raw:string):string {
  const clean = raw.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30).trim()
  const name = clean ? clean[0].toLocaleUpperCase() + clean.slice(1) : ''
  return GROUP_NAME.test(name) ? name : ''
}

/** "Active · 28 min left" from the link's closing time. */
export function leftText(expiresAt:string, now:number) {
  const left = Math.ceil((new Date(expiresAt).getTime() - now) / 60_000)
  if (!(left > 0)) return 'Closing now'
  return 'Active · ' + (left >= 60 ? Math.floor(left / 60) + ' h' + (left % 60 ? ' ' + (left % 60) + ' min' : '') : left + ' min') + ' left'
}

/** Reads the inline field: whole rupees (commas allowed), above the current budget, at most ₹99,99,999. */
export function parseBudget(text:string, current:number):{ok:true, amount:number}|{ok:false, message:string} {
  const clean = text.replace(/[₹,\s]/g, '')
  const amount = /^\d{1,7}$/.test(clean) ? Number(clean) : NaN
  if (!Number.isSafeInteger(amount) || amount > BUDGET_MAX) return {ok:false, message:'Enter a whole number of rupees, for example 2000.'}
  if (amount <= current) return {ok:false, message:'Enter an amount above your current budget of ₹' + current.toLocaleString('en-IN') + '.'}
  return {ok:true, amount}
}

/** One change between two views. who is the person's icon and name; you marks the viewer's own change. */
export type Change = {kind:'join'|'add'|'remove'|'budget', text:string, you:boolean, who?:Pick<GroupPerson, 'key'|'name'|'letter'|'tone'|'host'>, dish?:string}

const personOf = (view:GroupView, key:string) => view.participants.find(p => p.key === key)
const said = (view:GroupView, a:Pick<GroupAdd, 'key'|'name'>) => personOf(view, a.key)?.you ? 'You' : a.name

/**
 * What changed between two views: "Aman joined the group order.", "Aman added Veg Manchurian.", "You added 2 × Hakka
 * Noodles.", "Riya removed Paneer Roll.", "Sumit changed the budget to ₹2,000." The first view of a page has no
 * changes (nothing to compare with), and a view of another group (a new link) starts again.
 */
export function activity(prev:GroupView|null, next:GroupView):Change[] {
  if (!prev || prev.expiresAt !== next.expiresAt) return []
  const out:Change[] = []
  const known = new Set(prev.participants.map(p => p.key))
  for (const p of next.participants) if (!p.host && !known.has(p.key))
    out.push({kind:'join', text:(p.you ? 'You' : p.name) + ' joined the group order.', you:p.you, who:p})
  const push = (kind:'add'|'remove', a:GroupAdd, view:GroupView, dish:{dish_id:string, name:string}, n:number) => {
    const you = !!personOf(view, a.key)?.you
    out.push({kind, you, dish:dish.dish_id, who:{key:a.key, name:a.name, letter:a.letter, tone:a.tone, host:a.host},
      text:said(view, a) + (kind === 'add' ? ' added ' : ' removed ') + (n > 1 ? n + ' × ' : '') + dish.name + '.'})
  }
  for (const line of next.cart.items) {
    const old = prev.cart.items.find(i => i.dish_id === line.dish_id)
    const had = new Map((old?.added ?? []).map(a => [a.key, a]))
    for (const a of line.added) {
      const change = a.quantity - (had.get(a.key)?.quantity ?? 0)
      had.delete(a.key)
      if (change > 0) push('add', a, next, line, change)
      if (change < 0) push('remove', a, next, line, -change)
    }
    for (const a of had.values()) push('remove', a, next, line, a.quantity)
  }
  for (const old of prev.cart.items) if (!next.cart.items.some(i => i.dish_id === old.dish_id))
    for (const a of old.added) push('remove', a, next, old, a.quantity)
  if (prev.cart.budget !== next.cart.budget)
    out.push({kind:'budget', you:next.isHost, text:(next.isHost ? 'You' : next.hostName) + ' changed the budget to ₹' + next.cart.budget.toLocaleString('en-IN') + '.'})
  return out
}

/** "Added by Aman, you" for a cart line, in the order people added; the host is "Sumit (host)" to friends. */
export function addedBy(line:{added:readonly GroupAdd[]}, view:GroupView):string {
  return 'Added by ' + line.added.map(a => personOf(view, a.key)?.you ? 'you' : a.host ? a.name + ' (host)' : a.name).join(', ')
}

/** The hover/focus card of a contributor: their icon and name, "Host", and how many portions they added. Nothing else. */
export function contributor(view:GroupView, key:string):string {
  const p = personOf(view, key)
  if (!p) return ''
  return p.name + (p.you ? ' (you)' : '') + (p.host ? ' · Host' : '') + ' · added ' + p.portions + (p.portions === 1 ? ' item' : ' items')
}
