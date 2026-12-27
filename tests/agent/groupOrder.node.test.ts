// R56 (D-32): "I want to order as a group" got the generic help list. The AI planner still decides first; when it
// answers a group-order question without a concrete action (help, chat, clarify, an open suggestion), code replies with
// the app's own group-order steps, concisely, with at most one question. A named dish or cuisine still searches.
import test from 'node:test'
import assert from 'node:assert/strict'
import type {Event, Proposal} from '../../src/agent/contract.ts'
import {turn} from '../../src/agent/genie.ts'
import {SYSTEM_PROMPT} from '../../src/agent/gemini.server.ts'
import {fixture} from './fixture.ts'

const text=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>(e as {text:string}).text).join(' ')
const WRITES=['add_to_cart','place_order','cancel_order','preview_order'] as const
const writes=(f:ReturnType<typeof fixture>)=>WRITES.flatMap(t=>f.argsFor(t))
const questions=(s:string)=>(s.match(/\?/g)??[]).length
const PHRASES=['I want to order as a group','There are four people. How do we do a group order?','how does group ordering work',
  'can my friends add to my cart?','order dinner with my friends','invite friends to my order','can we share the cart','start a group order']
const AI_VERDICTS:Proposal[]=[{tool:'reply',intent:'help'},{tool:'reply',intent:'chat',text:'Sure, let me help with that.'},
  {tool:'clarify',slot:'request'},{tool:'suggest'} as Proposal]

test('every phrasing, whatever non-action verdict the AI gives, gets the app’s group steps from an empty cart', async () => {
  for (const m of PHRASES) for (const v of AI_VERDICTS) {
    const f=fixture(0)
    f.model.conversational=true
    const out=text(await f.send(m,v))
    assert.equal(f.inputs.length,1,'the AI was asked first: '+m)
    assert.match(out,/^Here’s how a group order works: tap Group order in the cart panel and add one dish/,m+' / '+v.tool)
    assert.match(out,/share the invite link/)
    assert.match(out,/Only you review and place the order\./)
    assert.doesNotMatch(out,/I can help you|Try:|Create invite link|choose how long/,'no generic list or old steps')
    assert.equal(questions(out),1,'one question at most')
    assert.match(out,/Which dish or restaurant would you like to start with\?$/)
    assert.deepEqual(writes(f),[],'nothing is added or ordered')
  }
})

test('with a dish in the cart: start now, from that restaurant, no question', async () => {
  const f=fixture(1)
  f.model.conversational=true
  const out=text(await f.send('I want to order as a group',{tool:'reply',intent:'help'}))
  assert.match(out,/^You can start one now: tap Group order in the cart panel and share the invite link that appears\./)
  assert.match(out,/each friend’s dishes are checked against their own saved diet and allergies, your allergy rules still apply to the whole order, and you see who added what/)
  assert.match(out,/cancel the group order early/)
  assert.equal(questions(out),0)
  assert.deepEqual(writes(f),[])
})

test('splitting the bill is answered honestly', async () => {
  const f=fixture(1)
  f.model.conversational=true
  const out=text(await f.send('can we split the bill for a group order?',{tool:'reply',intent:'help'}))
  assert.match(out,/Splitting the bill isn’t supported: one person places the order\./)
})

test('groups switched off: says so and offers ordering for everyone', async () => {
  const f=fixture(0)
  f.model.conversational=true
  f.queue.push({tool:'reply',intent:'help'})
  const events:Event[]=[]
  await turn(f.state,'I want to order as a group',{model:f.model,tools:f.tools,now:()=>f.stats.time,signal:new AbortController().signal,
    emit:e=>events.push(e),profileVersion:f.stats.profile,groups:false})
  const out=text(events)
  assert.match(out,/^Group orders aren’t available on this site right now\. You can still order for everyone yourself/)
  assert.doesNotMatch(out,/Group order in the cart panel/)
})

test('a named dish or a portions count still searches (no group answer)', async () => {
  const f=fixture(0)
  f.model.conversational=true
  const out=text(await f.send('group order of biryani with my friends',{tool:'search_restaurants',args:{query:'biryani'}} as Proposal))
  assert.doesNotMatch(out,/Here’s how a group order works/)
  assert.ok(f.argsFor('search_restaurants').length>0,'searched')
  const g=fixture(0)
  g.model.conversational=true
  const plain=text(await g.send('biryani for 4 people',{tool:'search_restaurants',args:{query:'biryani'}} as Proposal))
  assert.doesNotMatch(plain,/group order/i,'portions are not a group order')
})

test('the AI prompt tells the planner not to describe group features itself', () => {
  assert.match(SYSTEM_PROMPT,/Group orders \("order as a group", "with my friends", "how do we do a group order"\)/)
  assert.match(SYSTEM_PROMPT,/Never describe group features yourself\./)
})
