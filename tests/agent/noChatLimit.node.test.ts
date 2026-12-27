// R57 (D-31): there is no chat-wide spending limit. A price limits the message that states it (one search, one
// checkout); the saved profile budget is unchanged and still asks for its extra confirmation at checkout.
import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture,preview} from './fixture.ts'
import type {Event,Proposal} from '../../src/agent/contract.ts'

const said=(events:Event[])=>events.flatMap(e=>e.type==='text'?[e.text]:[]).join(' ')
const lastCart=(events:Event[])=>events.filter(e=>e.type==='cart').at(-1)?.cart
const search=(query:string):Proposal=>({tool:'search_restaurants',args:{query}})
const two:Proposal={tool:'add_to_cart',mode:'set',quantity:2}

// The reported group-order case: a ₹299 search, then a ₹320 cart with a ₹1,000 profile budget.
function reported() {
  const f=fixture(0,1000)
  f.dishes[1].price=160
  return f
}
async function cartOf320(f:ReturnType<typeof fixture>) {
  await f.send('show me rice',search('rice'))
  await f.send('add the first one',{tool:'add_to_cart',mode:'add',quantity:1})
  await f.send('make it two',two)
  assert.deepEqual([...f.cart],[['D0002',2]])
}

test('a ₹299 search limit applies to that search only: the later ₹320 cart can be reviewed', async () => {
  const f=reported()
  const found=await f.send('veg rice under ₹300',search('rice'))
  assert.equal(f.argsFor('search_restaurants').at(-1)?.max_price,299,'the search still honours its own price (under ₹300 = up to ₹299)')
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'],'the ₹1,000 dish is over that search’s price')
  assert.equal(Object.hasOwn(lastCart(found)!.restrictions.chat,'cap'),false,'no chat limit is sent to the page')
  await f.send('add the first one',{tool:'add_to_cart',mode:'add',quantity:1})
  const doubled=await f.send('make it two',two)
  assert.deepEqual([...f.cart],[['D0002',2]])
  assert.equal(lastCart(doubled)?.blocked,false,'₹320 is above the earlier ₹299 but nothing is blocked')
  const review=await f.send('checkout',preview)
  assert.deepEqual(f.argsFor('preview_order'),[{}],'no max_total from an earlier message')
  assert.ok(review.some(e=>e.type==='preview'),'the review is shown')
  assert.doesNotMatch(said(review),/spending limit|above the ₹/)
  assert.equal(f.stats.placed,0)
})

test('the next search without a price is not capped', async () => {
  const f=reported()
  await f.send('veg rice under ₹299',search('rice'))
  await f.send('show me curry and rice',search('curry'))
  assert.equal(f.argsFor('search_restaurants').at(-1)?.max_price,undefined)
})

test('a limit stored by an older version is ignored on the next message', async () => {
  const f=reported()
  await cartOf320(f)
  f.state.limits.cap=299 // as saved in a chat session before R57
  const review=await f.send('checkout',preview)
  assert.equal(f.state.limits.cap,undefined)
  assert.deepEqual(f.argsFor('preview_order'),[{}])
  assert.ok(review.some(e=>e.type==='preview'))
})

test('a price given with the checkout itself holds for that review only', async () => {
  const f=reported()
  await cartOf320(f)
  const low=await f.send('checkout if it’s under ₹300',{tool:'preview_order',max_total:299})
  assert.match(said(low),/^Your cart total \(₹320\) is above the ₹299 you mentioned, so I haven’t prepared a review\. Remove an item, or say “checkout” to review it at its current total\./)
  assert.deepEqual(f.argsFor('preview_order'),[])
  await f.send('checkout',preview)
  assert.deepEqual(f.argsFor('preview_order'),[{}])
})

test('the saved profile budget still applies: an order above it needs the extra confirmation', async () => {
  const f=fixture(0,300)
  f.dishes[1].price=160
  await cartOf320(f)
  await f.send('checkout',preview)
  const shown=f.events.filter(e=>e.type==='preview').at(-1)
  assert.ok(shown?.type==='preview')
  assert.equal(shown.summary.total,320)
  await f.send('yes')
  assert.equal(f.stats.placed,0,'one yes is not enough above the saved budget')
  assert.deepEqual(f.argsFor('place_order').length,1,'the server asked for its reconfirmation')
})

test('“set my budget to ₹X” explains there is no chat limit and points to the profile', async () => {
  const f=reported()
  const reply=said(await f.send('set my budget to ₹500'))
  assert.equal(reply,'I don’t keep a separate spending limit for a chat. Your saved budget is ₹1,000; to change it, edit Delivery profile. To limit one search, add a price, for example “veg thali under ₹500”.')
  await f.send('show me curry',search('curry'))
  assert.equal(f.argsFor('search_restaurants').at(-1)?.max_price,undefined,'the figure did not become a chat limit')
})

test('a budget phrase with a request uses the figure for that request only', async () => {
  const f=reported()
  const reply=said(await f.send('raise my budget to ₹250 and show me rice',search('rice')))
  assert.match(reply,/^I’ll look up to ₹250 for this request\. Your saved budget is ₹1,000; to change it, edit Delivery profile\./)
  assert.equal(f.argsFor('search_restaurants').at(-1)?.max_price,250)
  await f.send('show me curry',search('curry'))
  assert.equal(f.argsFor('search_restaurants').at(-1)?.max_price,undefined)
})
