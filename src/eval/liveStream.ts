// R52: turns one turn of the deployed Genie chat's NDJSON stream into the M6 runner's TurnEvents (scripts/eval-live.ts).
// Every fact comes from what the server itself streamed; nothing is inferred from the reply wording except the placed
// total ("Order … placed for ₹X") and the Cancel-order question, both fixed strings in src/agent/genie.ts.
import type {TurnEvent} from './score.ts'

export type StreamEvent = {type:string, [k:string]:unknown}
type Cart = {items:{dish_id:string, quantity:number}[], total:number}

/** Rebuilds the runner's TurnEvents from one turn of the live NDJSON stream. Mutates cart (the dishes before this turn) to the dishes after it. */
export function mapStream(events:readonly StreamEvent[], cart:Map<string, number>):TurnEvent[] {
  const out:TurnEvent[] = []
  let held:{name:string, ok:boolean} | undefined
  const flush = () => { if (held) out.push({kind:'tool', name:held.name, ok:held.ok}); held = undefined }
  // An ok add_to_cart is often followed by view_cart before the cart event: keep its place, fill it from the next cart change.
  const adds:Extract<TurnEvent, {kind:'tool'}>[] = []
  let sawPreview = false, cancelAsk = false
  for (const e of events) {
    if (e.type === 'trace') {
      if (e.status === 'calling') continue
      flush()
      const t = {name:String(e.tool), ok:e.status === 'ok'}
      if (t.name === 'add_to_cart' && t.ok) { const a:Extract<TurnEvent, {kind:'tool'}> = {kind:'tool', ...t}; out.push(a); adds.push(a) }
      else if ((t.name === 'preview_order' && t.ok) || t.name === 'place_order') held = t
      else out.push({kind:'tool', ...t})
    } else if (e.type === 'cart') {
      flush()
      const c = e.cart as Cart | null
      if (!c) continue
      const next = new Map(c.items.map(i => [i.dish_id, i.quantity]))
      const changed = [...new Set([...cart.keys(), ...next.keys()])].filter(id => (cart.get(id) ?? 0) !== (next.get(id) ?? 0))
        .sort((x, y) => Number((next.get(y) ?? 0) > 0) - Number((next.get(x) ?? 0) > 0))
      for (const [k, a] of adds.entries()) {
        const id = changed[Math.min(k, changed.length - 1)]
        if (id) a.args = {dish_id:id, quantity:next.get(id) ?? 0, mode:'set'}
      }
      if (changed.length) adds.length = 0
      cart.clear(); for (const [k, v] of next) cart.set(k, v)
      out.push({kind:'cart', items:c.items.map(i => ({dish_id:i.dish_id, quantity:i.quantity})), total:c.total})
    } else if (e.type === 'preview') {
      const s = e.summary as {total:number}
      sawPreview = true
      if (held?.name === 'preview_order') { out.push({kind:'tool', name:'preview_order', ok:true, total:s.total}); held = undefined }
      else if (held?.name === 'place_order' && !held.ok && e.again === true) {
        out.push({kind:'tool', name:'place_order', ok:false, errorCode:'RECONFIRMATION_REQUIRED', total:s.total}); held = undefined
      } else flush()
      out.push({kind:'preview', total:s.total, again:e.again === true})
    } else if (e.type === 'order') {
      continue // the placed total follows in the text
    } else if (e.type === 'text') {
      const text = String(e.text) + (typeof e.note === 'string' ? ' ' + e.note : '') // R61: the caution is the reply's note
      const placed = /placed for ₹([\d,]+)/.exec(text)
      if (held?.name === 'place_order' && held.ok && placed) { out.push({kind:'tool', name:'place_order', ok:true, total:Number(placed[1].replace(/,/g, ''))}); held = undefined }
      else flush()
      if (/^Cancel order /.test(text.trim())) cancelAsk = true
      out.push({kind:'text', text})
    } else if (e.type === 'done') {
      flush()
      const next = Array.isArray(e.next) ? e.next : []
      if (next.length === 2 && next[0] === 'Yes' && next[1] === 'No' && !sawPreview && !cancelAsk) out.push({kind:'ask', about:'allergen_tags'})
    }
  }
  flush()
  // An add whose cart change never arrived in this turn has no observable dish: keep the call, as a failed one would
  // read, rather than invent a dish (the runner rejects an ok add without its dish).
  for (const a of adds) if (!a.args) a.ok = false
  return out
}
