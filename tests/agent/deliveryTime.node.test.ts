// R54 (D-27): "What's the delivery time" got the off-topic template on the live site while "Where is my order?" got the
// ETA. The AI planner still decides first; code then checks its verdict: an "out of scope" or "clarify" answer to a
// delivery question is replaced by the order's (or cart's) delivery estimate. Nothing is ever written.
import test from 'node:test'
import assert from 'node:assert/strict'
import type {Event} from '../../src/agent/contract.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import {SYSTEM_PROMPT} from '../../src/agent/gemini.server.ts'
import {fixture,now} from './fixture.ts'

const text=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>(e as {text:string}).text).join(' ')
const offTopic=/I can only help with Twiggy food orders/
const WRITES=['add_to_cart','place_order','cancel_order'] as const
function ai(qty=0,order=false) {
  const f=fixture(qty)
  f.model.conversational=true
  if (order) {
    f.state.lastOrder='TEST-1'
    const call=f.tools.call.bind(f.tools)
    // The fixture's own call still runs, so its call log stays complete.
    f.tools.call=async(tool,args)=>{
      const r=await call(tool,args)
      return tool!=='track_order'?r:{isError:false,data:{order_id:'TEST-1',status:'PLACED',cancellable:true,restaurant_id:'R100',
        restaurant_name:'Masala Point 100',estimated_delivery_at:new Date(now+41*60000).toISOString(),items:[],total:250}}
    }
  }
  return f
}
const writes=(f:ReturnType<typeof fixture>)=>WRITES.flatMap(t=>f.argsFor(t))

test('the screenshot case: the AI said out_of_scope; code answers with the order’s estimate instead', async () => {
  const f=ai(0,true)
  const out=text(await f.send('What\'s the delivery time',{tool:'reply',intent:'out_of_scope'}))
  assert.equal(f.inputs.length,1,'the AI planner was asked first')
  assert.doesNotMatch(out,offTopic)
  assert.match(out,/Order TEST-1 from Masala Point 100 is placed\. Estimated delivery in about 41 min \(simulated\)\./)
  assert.deepEqual(f.argsFor('track_order'),[{order_id:'TEST-1'}])
  assert.deepEqual(writes(f),[])
})

test('the AI’s intended answer (track_order, as the prompt now says) gives the same estimate', async () => {
  assert.match(SYSTEM_PROMPT,/track_order: any question about an order’s status, delivery time or arrival/)
  assert.match(SYSTEM_PROMPT,/never out_of_scope/)
  for (const m of ['What\'s the delivery time','when will it arrive?','how long will it take']) {
    const f=ai(0,true)
    const out=text(await f.send(m,{tool:'track_order'}))
    assert.equal(f.inputs.length,1,m)
    assert.match(out,/Estimated delivery in about 41 min/,m)
  }
})

test('no order yet: the cart’s estimate, or a plain “no order yet”, never the off-topic text or an order-id question', async () => {
  let f=ai(1)
  let out=text(await f.send('What\'s the delivery time?',{tool:'reply',intent:'out_of_scope'}))
  assert.match(out,/^Nothing is ordered yet\. Your cart would take about 25 min to deliver \(estimate\)\. Say “checkout” to review it\./)
  assert.deepEqual(writes(f),[])
  assert.equal(f.argsFor('preview_order').length,0,'no checkout starts on a question')
  f=ai(0)
  out=text(await f.send('what is the ETA',{tool:'clarify',slot:'request'}))
  assert.match(out,/^There’s no order yet, so there’s no delivery time to show\./)
  f=ai(0)
  out=text(await f.send('when will my delivery arrive',{tool:'track_order'}))
  assert.doesNotMatch(out,/What is your order ID\?/)
  assert.match(out,/There’s no order yet/)
})

test('real off-topic questions still get the off-topic reply; delivery words alone do not override other AI actions', async () => {
  let f=ai(0,true)
  assert.match(text(await f.send('tell me a joke',{tool:'reply',intent:'out_of_scope'})),offTopic)
  f=ai(0,true)
  await f.send('show me dishes with fast delivery',{tool:'search_restaurants',args:{}})
  assert.equal(f.argsFor('track_order').length,0,'a search proposal is kept')
  assert.ok(f.argsFor('search_restaurants').length>=1)
})

test('rule planner and AI failure: the fallback’s “clarify” is answered the same way', async () => {
  // Rule planner only (no AI configured).
  let f=fixture(0)
  f.state.lastOrder='TEST-1'
  const rule=createLocalPlanner()
  f.model.decide=rule.decide
  let out=text(await f.send('What\'s the delivery time'))
  assert.doesNotMatch(out,/didn’t catch/)
  assert.match(out,/Order TEST-1 is placed\./)
  // The AI planner fails (no proposal queued) and the rule planner takes over.
  f=ai(1)
  f.model.fallback=rule
  out=text(await f.send('What\'s the delivery time'))
  assert.equal(f.inputs.length,1,'the AI was tried first')
  assert.match(out,/Your cart would take about 25 min/)
})

test('“Where is my order?” keeps its exact fast path', async () => {
  const f=ai(0,true)
  const out=text(await f.send('Where is my order?'))
  assert.equal(f.inputs.length,0)
  assert.match(out,/Estimated delivery in about 41 min/)
})
