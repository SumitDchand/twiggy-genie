// R59: the Review order page's state, derived only from what the chat streamed (rows) and the server cart. Pure, so it
// is tested without a browser (tests/ui/review.node.test.ts). The page never decides that an order can be placed:
// "Place order" sends "yes", and the server still checks the confirmation, an unchanged cart and every gate.
import type {Cart, Summary} from '../../../src/agent/contract.ts'
import {stoppedText, type Checks, type Row} from './view.ts'

export type ReviewState =
  | {kind:'preparing'}
  | {kind:'ready', summary:Summary, checks:Checks|null, again:boolean}
  /** The cart differs from the reviewed one (a friend added a dish, another tab changed it): review again first. */
  | {kind:'changed', summary:Summary, checks:Checks|null, budget?:true}
  | {kind:'placing', summary:Summary, checks:Checks|null}
  | {kind:'placed', summary:Summary|null, orderId:string}
  /** No review to show: Genie's own words say why (empty cart, a limit, a paused chat, an expired review, a "no"). */
  | {kind:'problem', text:string|null}

/** The reviewed lines and total are exactly the cart's. */
export function cartMatches(summary:Summary, cart:Cart|null) {
  if (!cart || cart.total !== summary.total || cart.items.length !== summary.items.length) return false
  return summary.items.every((l, i) => {
    const c = cart.items[i]
    return c.dish_id === l.dish_id && c.quantity === l.quantity && c.line_total === l.line_total
  })
}

const yes = (r:Row|undefined) => r?.type === 'user' && /^yes$/i.test(r.text)

/** from: the first row of this review (the "Review order" press, or the chat turn whose preview opened the page). */
export function reviewState(rows:readonly Row[], from:number, cart:Cart|null, busy:boolean):ReviewState {
  const mine = rows.slice(from)
  const p = mine.findLastIndex(r => r.type === 'preview')
  const o = mine.findLastIndex(r => r.type === 'order')
  const preview = p >= 0 ? mine[p] as Extract<Row, {type:'preview'}> : null
  if (o >= 0 && o > p) return {kind:'placed', summary:preview?.summary ?? null, orderId:(mine[o] as Extract<Row, {type:'order'}>).order_id}
  const lastText = () => {
    const t = mine.findLast(r => r.type === 'text' || r.type === 'stopped')
    return t?.type === 'text' ? t.text : t?.type === 'stopped' ? stoppedText(t.synced) : null
  }
  if (!preview) return busy ? {kind:'preparing'} : {kind:'problem', text:lastText()}
  const after = mine.slice(p + 1)
  const asked = after.findLast(r => r.type === 'user')
  if (asked) {
    if (yes(asked) && busy) return {kind:'placing', summary:preview.summary, checks:preview.checks}
    // Any other message after the review (a "no", an edit, "checkout" again) ends it; a new review arrives as a new row.
    if (busy) return {kind:'preparing'}
    return {kind:'problem', text:lastText()}
  }
  // R63: a quiet cart or budget change after the review (the page's note says which) ends it too.
  const closed = after.findLast(r => r.type === 'note' && r.closes)
  if (closed?.type === 'note' && /budget/.test(closed.text) && cartMatches(preview.summary, cart)) return {kind:'changed', summary:preview.summary, checks:preview.checks, budget:true}
  if (closed || !cartMatches(preview.summary, cart)) return {kind:'changed', summary:preview.summary, checks:preview.checks}
  return {kind:'ready', summary:preview.summary, checks:preview.checks, again:preview.again}
}
