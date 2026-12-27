// R54 (D-28): "Show me vegetarian food under ₹300 without peanuts, delivered within 45 minutes." paused ordering on the
// live site. Cause: "without X" read to the end of the message, so after the 45-minute limit was parsed and removed,
// "delivered" was left in the allergen list and, being no allergen, held the chat. The peanut rule is now kept apart
// from the delivery clause; the time limit is applied only from each dish's ETA (a dish without one is left out, never
// guessed); and anything else unrecognised after "without" still holds, as before.
import test from 'node:test'
import assert from 'node:assert/strict'
import type {Event} from '../../src/agent/contract.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import {avoidedTerms,limits,restrict} from '../../src/agent/safety.ts'
import {fixture} from './fixture.ts'

const ASK='Show me vegetarian food under ₹300 without peanuts, delivered within 45 minutes.'
const text=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>(e as {text:string}).text).join(' ')
const parse=(m:string)=>{const l=limits(); restrict(l,m); return l}

test('the combined request: price, diet, peanut tag and time are all parsed, and nothing is held', () => {
  const l=parse(ASK)
  assert.equal(l.hold,false)
  assert.deepEqual([l.cap,l.etaMinutes,[...l.allergens],[...l.diets]],[299,45,['peanut'],['veg']])
  for (const m of ['food without peanuts, within 45 minutes','food without peanuts delivered within 45 minutes',
    'food without peanuts that arrives in 45 minutes','no peanuts, in 30 minutes','veg food delivered within 45 minutes without peanuts']) {
    const v=parse(m)
    assert.equal(v.hold,false,m)
    assert.deepEqual([...v.allergens],['peanut'],m)
    assert.ok(v.etaMinutes===45||v.etaMinutes===30,m)
  }
  assert.equal(avoidedTerms('peanuts, delivered .'),'peanuts')
  assert.equal(avoidedTerms('peanuts that arrives'),'peanuts')
})

test('allergy safeguards are unchanged: anything else unrecognised after “without” still holds', () => {
  for (const m of ['food without peanuts, sesame','without peanuts, delivered by tomorrow','without peanuts, delivered fast',
    'without peanuts, sesame, delivered within 45 minutes','no peanuts or sesame delivered in 20 min','without ,','without delivered']) {
    assert.equal(parse(m).hold,true,m)
  }
})

test('rule planner: “within 45 minutes” is a time limit, never a ₹4 price cap', async () => {
  const rule=createLocalPlanner()
  const decide=(message:string)=>rule.decide({message,history:[],cart:[],choices:[]},new AbortController().signal)
  assert.deepEqual(await decide('food delivered within 45 minutes'),{tool:'search_restaurants',args:{max_eta_minutes:45}})
  assert.deepEqual(await decide('paneer under 300, delivered in 45 minutes'),{tool:'search_restaurants',args:{max_price:300,max_eta_minutes:45,query:'paneer'}})
  assert.deepEqual(await decide('checkout within 45 minutes'),{tool:'preview_order'})
  assert.deepEqual(await decide('checkout under 400'),{tool:'preview_order',max_total:400})
})

function shop() {
  const f=fixture(0)
  // On time and untagged; over the time limit; no ETA (cannot be checked); peanut-tagged.
  f.dishes.push(
    {id:'D0003',name:'Veg Pulao',price:150,spice_level:1,allergens:[],jain_friendly:false,allowed:true,veg_type:'veg',eta_minutes:60},
    {id:'D0004',name:'Lemon Rice',price:120,spice_level:1,allergens:[],jain_friendly:false,allowed:true,veg_type:'veg',eta_minutes:null as unknown as number},
    {id:'D0005',name:'Peanut Chaat',price:100,spice_level:2,allergens:['peanut'],jain_friendly:false,allowed:true,veg_type:'veg',eta_minutes:20})
  return f
}

test('controller, rule planner: options are shown, each estimated within 45 min; late, unknown-ETA and tagged dishes are left out', async () => {
  const f=shop()
  f.model.decide=createLocalPlanner().decide
  const out=text(await f.send(ASK))
  assert.doesNotMatch(out,/paused ordering|can’t check that requirement/)
  assert.match(out,/in this chat I’ll leave out dishes whose menu tags list peanut/)
  assert.match(out,/Here is 1 vegetarian option up to ₹299 estimated to arrive within 45 min\./)
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'])
  assert.deepEqual(f.argsFor('search_restaurants').at(-1),{max_price:299,max_eta_minutes:45,veg_only:true})
  // Picking still asks about the tag limit first, then adds.
  await f.send('add the first one')
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  await f.send('yes')
  assert.deepEqual(f.argsFor('add_to_cart').map(a=>a.dish_id),['D0002'])
})

test('controller, AI planner first: the AI picks the action; code applies the parsed price, time, diet and tag limits', async () => {
  const f=shop()
  f.model.conversational=true
  const out=text(await f.send(ASK,{tool:'search_restaurants',args:{query:'vegetarian food',max_price:1000}}))
  assert.equal(f.inputs.length,1,'the AI planner was asked')
  assert.deepEqual(f.inputs[0].profile,{budget:2000,cap:299,etaMinutes:45,meal:f.inputs[0].profile!.meal})
  assert.doesNotMatch(out,/paused ordering/)
  const args=f.argsFor('search_restaurants')[0]
  assert.equal(args.max_price,299,'the AI’s own price is dropped; the user’s limit applies')
  assert.equal(args.max_eta_minutes,45)
  assert.ok(f.state.choices.every(c=>c.id==='D0002'))
})
