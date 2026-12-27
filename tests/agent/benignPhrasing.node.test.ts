// R31: benign phrasing must not pause ordering; allergy and health statements still must. Plus the Hinglish
// lexicon and one-click cart commands. Synthetic fixture only; no provider or network.
import assert from 'node:assert/strict'
import test from 'node:test'
import {limits,normalizeLexicon,restrict} from '../../src/agent/safety.ts'
import type {Event} from '../../src/agent/contract.ts'
import {add,fixture,menu,preview} from './fixture.ts'

const answers=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>e.type==='text'?e.text:'').join(' ')
const held=(text:string)=>{const l=limits();restrict(l,normalizeLexicon(text));return l}

test('R31 · benign phrasing does not pause ordering',()=>{
  for (const text of [
    'less spicy please','veg only','only veg biryani','no rush, show me noodles','can you show me noodles',
    'kam teekha paneer','biryani 300 ke andar','mujhe dosa chahiye','pure veg thali for the family',
    'something mild for lunch','show me hakka noodles','proceed to checkout','not too spicy','chole bhature jaldi',
    'show me popular dishes','i want gulab jamun','paneer tikka for two people','okay thanks','keep it under 400',
  ]) {
    const l=held(text)
    assert.equal(l.hold,false,text)
    assert.equal(l.allergens.size,0,text)
  }
})

test('R31 · allergy, health and unverifiable avoidance still pause ordering',()=>{
  for (const text of [
    'I am allergic to peanuts','no onion please','without garlic','I am diabetic, show biryani','my kid reacts to sesame',
    'gluten-free dosa','low sodium food','I cannot eat shellfish','something for my celiac friend','avoid mustard',
    'keto meals only','no nuts','sugar free dessert','i am pregnant, what can i eat','everything except dairy',
  ]) {
    const l=held(text)
    assert.ok(l.hold||l.allergens.size>0,text)
  }
  assert.deepEqual([...held('I am allergic to peanuts').allergens],['peanut'])
})

test('R31 · the lexicon rewrites only listed phrases and keeps other text verbatim',()=>{
  assert.equal(normalizeLexicon('kam teekha paneer'),'mild paneer')
  assert.equal(normalizeLexicon('biryani 300 ke andar'),'biryani under 300')
  assert.equal(normalizeLexicon('dosa 250 tak'),'dosa up to 250')
  assert.equal(normalizeLexicon('mujhe panir chahiye'),'i want paneer')
  assert.equal(normalizeLexicon('biriyani dikhao'),'show biryani')
  assert.equal(normalizeLexicon('do plate chole'),'two portions chole')
  assert.equal(normalizeLexicon('non veg biryani'),'nonveg biryani')
  assert.equal(normalizeLexicon('swap the curry for something less spicy'),'swap the curry for something less spicy')
  assert.equal(normalizeLexicon('Track TEST-1'),'Track TEST-1')
  assert.equal(normalizeLexicon('yes'),'yes')
  // The lexicon never invents a restriction.
  assert.equal(held('pure veg').allergens.size,0)
})

test('R31 · one-click add needs a dish on the current list; set changes only a cart line',async()=>{
  const f=fixture()
  assert.match(answers(await f.send('add 1 D0002')),/.+/)
  assert.deepEqual(f.argsFor('add_to_cart'),[],'not on any displayed list')
  await f.send('show menu',menu)
  await f.send('add 1 D0002')
  assert.deepEqual([...f.cart],[['D0002',1]])
  await f.send('set D0002 to 3')
  assert.deepEqual([...f.cart],[['D0002',3]])
  await f.send('set D0002 to 2')
  assert.deepEqual([...f.cart],[['D0002',2]])
  await f.send('remove D0002',{tool:'add_to_cart',mode:'set',quantity:0})
  assert.deepEqual([...f.cart],[])
  assert.equal(f.inputs.length,3,'the unlisted add, the menu and the typed removal used the model; one-click commands did not')
})

test('R31/R57 · set is not blocked by a price from an earlier message, and never runs during a hold',async()=>{
  const f=fixture(1)
  await f.send('keep it under 1500')
  assert.match(answers(await f.send('set D0001 to 2')),/Updated Curry to 2\./,'an earlier price is not a chat-wide limit')
  assert.deepEqual([...f.cart],[['D0001',2]])
  const g=fixture(1)
  await g.send('I want diabetic meals')
  await g.send('food only')
  assert.match(answers(await g.send('set D0001 to 3')),/paused/i)
  assert.deepEqual([...g.cart],[['D0001',1]])
  assert.deepEqual(g.inputs,[])
})

test('R31 · a one-click add still goes through preview and an explicit yes',async()=>{
  const f=fixture()
  await f.send('show menu',menu)
  await f.send('add 1 D0002')
  await f.send('checkout',preview)
  assert.deepEqual(f.argsFor('place_order'),[])
  const placed=await f.send('yes')
  assert.equal(f.stats.placed,1)
  assert.deepEqual(placed.filter(e=>e.type==='order'),[{type:'order',order_id:'TEST-1'}],'the page gets the id to open live tracking')
  assert.ok(add)
})

test('R31c · an unfamiliar dish in a plain request is searched with a disclosure, never held',async()=>{
  for (const [text,query] of [['i want to order a cake under 300','cake'],['burger please','burger'],['can i get momos','momos'],
    ['find chocolate cake','chocolate cake'],['cake for my party please','cake']] as const) {
    const l=held(text)
    assert.equal(l.hold,false,text)
    const f=fixture()
    const events=await f.send(text)
    assert.deepEqual(f.argsFor('search_restaurants').map(a=>a.query),[query],text)
    assert.match(answers(events),/No new dietary restriction was applied or saved/,text)
    assert.deepEqual(f.inputs,[],'a direct dish search does not need the model')
  }
  assert.equal(held('i want to order a cake under 300').cap,299)
})

test('R31c · avoidance, health or long unfamiliar phrasing still holds',async()=>{
  for (const text of ['eggless cake','sugar free cake please','cake without gluten','i need diabetic friendly cake',
    'cake no nuts','a cake for my celiac son with extra frosting','i want pcos friendly food']) {
    const l=held(text)
    assert.ok(l.hold||l.allergens.size>0,text)
  }
})
