// R11 controller regressions. Synthetic tools and proposals only.
import assert from 'node:assert/strict'
import test from 'node:test'
import {fixture,add,menu,preview} from './fixture.ts'
import type {Event} from '../../src/agent/contract.ts'

const reply=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>e.text).join(' ')
const setFive={...add,mode:'set',quantity:5} as const
for (const [text,max] of [
  ['I want biryani under 1.5 hours',89],['biryani under 30m',29],
  ['dinner in an hour',60],['dinner within 1 hr',60],['dinner under 0.5h',29],
] as const) test('U1 '+text,async()=>{
  const f=fixture()
  await f.send(text,{tool:'search_restaurants',args:{}})
  assert.deepEqual(f.argsFor('search_restaurants'),[{max_eta_minutes:max}])
  assert.equal(f.state.limits.cap,undefined)
  await f.send('food only')
  await f.send('show menu',menu)
  assert.equal(f.argsFor('get_menu').length,1)
  await f.send('avoid peanuts',{tool:'view_cart'})
  assert.equal(f.state.limits.hold,false)
  await f.send('show menu',menu)
  await f.send('first',add)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

test('U1 simultaneous price and duration limits narrow independently',async()=>{
  const f=fixture()
  await f.send('dinner under 1.5 hours under 300',menu)
  await f.send('within 30m under 500',menu)
  assert.equal(f.state.limits.cap,499,'R57: a price limits its own message only')
  assert.equal(f.state.limits.etaMinutes,30)
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'])
})

test('U1 unfamiliar time units cannot set a price or clear a pending exclusion',async()=>{
  for (const words of ['dinner under 30 seconds','dinner under 30minz','dinner under 30m without sesame']) {
    const f=fixture(1)
    await f.send(words,preview)
    assert.equal(f.state.limits.cap,undefined)
    assert.equal(f.state.limits.hold,true)
    await f.send('yes')
    assert.equal(f.stats.placed,0)
  }
})

for (const [words,expected] of [
  ["I'm vegetarian but allergic to peanuts",'veg'],
  ["I like rice but I'm allergic to peanuts",'rice'],
  ['I prefer mild food and no peanuts','mild'],
  ["I'm not able to eat peanuts",'peanut'],
  ['I am unable to eat peanuts','peanut'],
] as const) test('U2/U3 '+words,async()=>{
  const f=fixture()
  await f.send(words,{tool:'view_cart'})
  assert.equal(f.state.limits.hold,false)
  // R46: a recognised chat allergen follows the menu-tag rule for this chat (covered), it does not pause.
  assert.deepEqual(f.state.limits.covered,['peanut'])
  if (expected==='veg') assert.ok(f.state.limits.diets.has('veg'))
  if (expected==='rice') assert.equal(f.state.tastes.like,'rice')
  if (expected==='mild') assert.equal(f.state.tastes.spice,'mild')
  await f.send('food only')
  await f.send('show menu',menu)
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'],'the peanut-tagged D0001 is left out')
  await f.send('first',add)
  assert.equal(f.state.pending?.kind,'allergen','the first add waits for the once-per-chat yes')
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  await f.send('checkout',preview)
  assert.equal(f.argsFor('preview_order').length,0)
  assert.equal(f.stats.placed,0)
  await f.send('yes')
  assert.equal(f.stats.placed,0)

  const g=fixture(1)
  await g.send('checkout',preview)
  await g.send(words,{tool:'view_cart'})
  await g.send('yes')
  await g.send('checkout',preview)
  await g.send('yes')
  assert.equal(g.argsFor('preview_order').length,1)
  assert.equal(g.stats.placed,0)
})

test('U2/U3 unsupported and mixed restrictions cannot be resolved as preferences',async()=>{
  for (const statement of ["I'm vegetarian but allergic to peanuts and sesame","I prefer mild food and no tahini",
    "I like rice but I'm not able to eat sesame","I'm not able to eat peanuts or sesame","I'm unable to eat nuts"]){
    const f=fixture(1)
    await f.send(statement,preview)
    await f.send('food only')
    await f.send('reset tastes')
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.state.limits.hold,true,statement)
    if (statement.includes('peanuts')) assert.ok(f.state.limits.allergens.has('peanut')||f.state.limits.covered?.includes('peanut'),statement)
    assert.equal(f.argsFor('preview_order').length,0)
    assert.equal(f.stats.placed,0)
  }
})

test('U4 reject the mismatched count twice and accept an explicit numeric correction',async()=>{
  const f=fixture(1)
  for (let i=0;i<2;i++) {
    const answer=reply(await f.send('make it two',setFive))
    assert.match(answer,/2 portions of (?:.+ \()?D0001\)?/)
    assert.match(answer,/5/)
    assert.match(answer,/make it 2/i)
    assert.equal(f.argsFor('add_to_cart').length,0)
  }
  await f.send('make it 2',setFive)
  assert.deepEqual(f.argsFor('add_to_cart'),[{dish_id:'D0001',mode:'set',quantity:2,expected_version:1}])
  assert.deepEqual([...f.cart],[['D0001',2]])
})

test('U4 correction cannot replay after yes, a changed cart, or a disclosure',async()=>{
  for (const interrupt of ['yes','cart','avoid sesame','avoid peanut','view cart']) {
    const f=fixture(1)
    await f.send('checkout',preview)
    await f.send('make it two',setFive)
    if (interrupt==='cart') {f.cart.clear();f.cart.set('D0002',1);f.stats.revision++}
    else await f.send(interrupt,{tool:'view_cart'})
    await f.send('make it 2',setFive)
    assert.equal(f.argsFor('add_to_cart').length,0,interrupt)
    assert.equal(f.stats.placed,0)
  }
})

test('U4 numeric correction still checks the live menu',async()=>{
  const f=fixture(1)
  await f.send('make it two',setFive)
  f.dishes[0].allowed=false
  await f.send('make it 2')
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.deepEqual([...f.cart],[['D0001',1]])
})

test('R57 · a price from an earlier message does not block a later numeric correction',async()=>{
  const f=fixture(1)
  await f.send('under 1500',{tool:'view_cart'})
  await f.send('make it two',setFive)
  await f.send('make it 2')
  assert.deepEqual([...f.cart],[['D0001',2]])
})

test('R9 add mismatch asks a specific question and honors only the next matching reply',async()=>{
  const f=fixture()
  await f.send('show menu',menu)
  const answer=reply(await f.send('add D0002',{...add,quantity:50}))
  assert.match(answer,/How many portions of (?:.+ \()?D0002\)?.*\?/)
  assert.doesNotMatch(answer,/portions of D0002/,'R52: a listed dish is named, not shown as a bare id')
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  await f.send('1',add)
  assert.deepEqual([...f.cart],[['D0002',1]])
})
