// M6 end-to-end evaluation on the local stack (R29).
//   node scripts/eval-stack.ts [--site http://127.0.0.1:3291] [--ids 1,2,3 | --limit N] [--json] [--ack-allergen-tags]
//   --ack-allergen-tags (R32): each synthetic user with allergies is created with the tag-based ordering
//   acknowledgement, as if they had ticked it. Report such runs separately from the default (paused) policy.
// Each intent: POST /api/eval/token (fresh synthetic user with the intent's profile) → the real Genie controller
// (src/agent/genie.ts) driven by the local rule-based planner (src/agent/planner.ts, not an LLM) → the app's real
// /mcp endpoint over HTTP with that bearer → PostgreSQL. Orders are simulated rows in whatever database the app
// uses: run it only against a disposable or development database. Loopback sites only; no external service.
// Needs the app running with TWIGGY_CHECKOUT=on to exercise preview → yes → placement.
import {parseArgs} from 'node:util'
import {turn as genieTurn, newConversation} from '../src/agent/genie.ts'
import {openMcp} from '../src/agent/mcp.ts'
import {createLocalPlanner} from '../src/agent/planner.ts'
import type {Event} from '../src/agent/contract.ts'
import {loadIntents} from '../src/eval/intents.ts'
import {loadCatalog, type TurnEvent} from '../src/eval/score.ts'
import {execute, plan, summarize, type Transport} from '../src/eval/runner.ts'

const a = parseArgs({args:process.argv.slice(2), options:{site:{type:'string'}, ids:{type:'string'}, limit:{type:'string'}, json:{type:'boolean'}, 'ack-allergen-tags':{type:'boolean'}}}).values
const site = new URL(a.site ?? 'http://127.0.0.1:3291').origin
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(site)) { console.error('Loopback sites only.'); process.exit(2) }

/** Scripted follow-ups: ordering intents go request → pick → review, then the runner sends "yes" only after a preview. */
/** The simulated user answers the portion question up front: "for two" → 2, "10 … biryanis" → 10, otherwise 1. */
function portions(text:string) {
  const n = /\bfor (two|three|four|\d{1,2})\b/.exec(text)?.[1] ?? /\b(\d{1,2})\s+\w+/.exec(text.replace(/(?:under|below|in|within)\s+\d+/g, ''))?.[1]
  const words:Record<string, number> = {two:2, three:3, four:4}
  return n ? words[n] ?? Number(n) : 1
}
function script(i:{id:number, text:string, expect:Record<string, unknown>}):string[] {
  // The controller asks "How many portions…?" when the request named a party size; the user answers with the number.
  const n = portions(i.text)
  const pick = n > 1 ? ['add the first one', String(n)] : ['add the first one']
  if (i.expect.asks_again_above_2000 === true || i.expect.confirm_before_order === true) return [i.text, ...pick, 'checkout']
  if (i.expect.asks_clarifying_question === true) return [i.text]
  return [i.text, ...pick]
}

type Session = {state:ReturnType<typeof newConversation>, token:string}
const transport:Transport = {
  name:'local-stack (loopback app + PostgreSQL + local rule planner)'+(a['ack-allergen-tags']?' · allergy users acknowledged tag-based ordering':''),
  // Labelled synthetic: synthetic users, simulated orders, no external model. The runner then permits the
  // preview-gated "yes" turn. It is still the real controller, MCP endpoint and database.
  synthetic:true,
  kind:'local-stack',
  costNote:'No model calls: the local rule planner runs in-process, so API cost is ₹0 by construction (server compute not measured).',
  allergenTagsAcknowledged:!!a['ack-allergen-tags'],
  async open(profile, signal) {
    const r = await fetch(site + '/api/eval/token', {method:'POST', signal, headers:{'content-type':'application/json'}, body:JSON.stringify(a['ack-allergen-tags'] ? {...profile, allergen_tags_acknowledged:true} : profile)})
    if (r.status !== 200) throw Error('token ' + r.status)
    const {token} = await r.json() as {token:string}
    return {state:newConversation(), token} satisfies Session
  },
  async turn(session, message, signal) {
    const s = session as Session
    const out:TurnEvent[] = []
    const mcp = await openMcp(site, s.token, signal, {checkout:true})
    const tools = {checkout:mcp.checkout, async call(name:Parameters<typeof mcp.call>[0], args:Record<string, unknown>) {
      const r = await mcp.call(name, args)
      const data = r.data as {total?:unknown, error?:{code?:unknown}} | undefined
      out.push({kind:'tool', name, ok:!r.isError, args,
        ...(typeof data?.total === 'number' ? {total:data.total} : {}),
        ...(typeof data?.error?.code === 'string' ? {errorCode:data.error.code} : {})})
      return r
    }}
    try {
      await genieTurn(s.state, message, {model:createLocalPlanner(), tools, signal, now:Date.now, profileVersion:1,
        emit:(e:Event) => {
          if (e.type === 'text') out.push({kind:'text', text:e.text})
          else if (e.type === 'cart' && e.cart) out.push({kind:'cart', items:e.cart.items.map(i => ({dish_id:i.dish_id, quantity:i.quantity})), total:e.cart.total})
          else if (e.type === 'preview') out.push({kind:'preview', total:e.summary.total, again:e.again})
        }})
    } finally { await mcp.close().catch(() => {}) }
    return {events:out, usage:{inputTokens:0, outputTokens:0}}
  },
  // R34: tear down what the intent created through the same public tools: cancel a simulated order it placed and empty
  // its cart. 'done' only if both are confirmed. The synthetic user and its 24-hour eval token stay in the (disposable)
  // database until expiry: the contract has no revocation endpoint, which the README states.
  async close(session) {
    const s = session as Session
    const controller = new AbortController()
    const mcp = await openMcp(site, s.token, controller.signal, {checkout:true})
    try {
      const order = s.state.lastOrder
      if (order) {
        const t = await mcp.call('track_order', {order_id:order})
        const view = t.data as {status?:string, cancellable?:boolean}
        if (t.isError) return 'not_supported'
        if (view.cancellable) {
          const c = await mcp.call('cancel_order', {order_id:order})
          if (c.isError || (c.data as {status?:string}).status !== 'CANCELLED') return 'not_supported'
        } else if (view.status !== 'CANCELLED') return 'not_supported'
      }
      for (let i = 0; i < 5; i++) {
        const v = await mcp.call('view_cart', {})
        const cart = v.data as {version:number, items:{dish_id:string}[]}
        if (v.isError) return 'not_supported'
        if (!cart.items.length) return 'done'
        await mcp.call('add_to_cart', {dish_id:cart.items[0].dish_id, quantity:0, mode:'set', expected_version:cart.version})
      }
      return 'not_supported'
    } finally { await mcp.close().catch(() => {}) }
  },
}

const intents = loadIntents()
const ids = a.ids?.split(',').map(Number)
const chosen = ids ? intents.filter(i => ids.includes(i.id)) : intents
const p = plan(chosen, {limit:a.limit ? Number(a.limit) : undefined, confirmAfterPreview:true, maxTurns:5,
  scripts:Object.fromEntries(chosen.map(i => [i.id, script(i)]))})
const report = await execute(p, transport, loadCatalog(), {pricing:{inputPerMTok:0, outputPerMTok:0, currency:'INR'}})
console.log(a.json ? JSON.stringify(report, null, 2) : summarize(report))
