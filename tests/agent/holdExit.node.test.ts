// R31: exits from a dietary hold, and a fresh conversation. Synthetic fixture only; no provider or network.
import assert from 'node:assert/strict'
import test from 'node:test'
import {canonicalRemoval,isNewChat} from '../../src/agent/genie.ts'
import type {Event} from '../../src/agent/contract.ts'
import {fixture,preview} from './fixture.ts'

const answers=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>e.type==='text'?e.text:'').join(' ')

test('R31 · removal phrasing maps to one canonical removal and nothing broader',()=>{
  assert.equal(canonicalRemoval('Delete the paneer one'),'remove the paneer one')
  assert.equal(canonicalRemoval('please take out D0001 from my cart.'),'remove d0001')
  assert.equal(canonicalRemoval('pav bhaji hata do'),'remove pav bhaji')
  assert.equal(canonicalRemoval('hatao curry'),'remove curry')
  assert.equal(canonicalRemoval('remove it'),'remove it')
  assert.equal(canonicalRemoval('remove everything'),undefined)
  assert.equal(canonicalRemoval('remove curry and rice'),undefined)
  assert.equal(canonicalRemoval('add curry'),undefined)
  for (const text of ['start new chat','Start a fresh conversation.','new chat','start over','naya chat shuru karo']) assert.ok(isNewChat(text),text)
  for (const text of ['start new chat and add curry','new chat yes','chat']) assert.ok(!isNewChat(text),text)
})

test('R31 · during a hold, plain removal phrasing removes the named line without consulting the model',async()=>{
  const f=fixture(1)
  f.cart.set('D0002',1)
  await f.send('I want diabetic meals')
  await f.send('food only')
  assert.ok(f.state.limits.hold)
  await f.send('delete the curry one')
  await f.send('rice hata do')
  assert.deepEqual(f.argsFor('add_to_cart'),[
    {dish_id:'D0001',mode:'set',quantity:0,expected_version:1},
    {dish_id:'D0002',mode:'set',quantity:0,expected_version:2},
  ])
  assert.ok(f.state.limits.hold,'a removal never releases the hold')
  assert.deepEqual(f.inputs,[],'held text is never sent to a model')
})

test('R31 · during a hold, viewing the cart works and other requests get concrete exits',async()=>{
  const f=fixture(1)
  await f.send('I want diabetic meals')
  await f.send('food only')
  assert.match(answers(await f.send('show my cart')),/cart totals ₹1,000/)
  const blocked=answers(await f.send('add rice please'))
  assert.match(blocked,/paused/i)
  assert.match(blocked,/remove the paneer one.*view your cart.*start new chat/)
  assert.match(answers(await f.send('remove everything')),/paused/i)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.deepEqual(f.argsFor('preview_order'),[])
  assert.deepEqual(f.inputs,[])
})

test('R31 · an ambiguous partial name never guesses',async()=>{
  const f=fixture(1)
  f.dishes.push({...f.dishes[0],id:'D0003',name:'Curry Rice',price:300})
  f.cart.set('D0003',1)
  await f.send('I want diabetic meals')
  await f.send('food only')
  assert.match(answers(await f.send('remove the curry one')),/Which dish do you mean/)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

test('R31 · start new chat clears the hold and chat-only limits, keeps the cart, and burns the pending preview',async()=>{
  const f=fixture(1)
  await f.send('checkout',preview)
  assert.ok(f.state.pending)
  await f.send('I am allergic to peanuts')
  await f.send('I want diabetic meals')
  assert.ok(f.state.limits.hold)
  const fresh=answers(await f.send('start new chat'))
  assert.match(fresh,/Started a new chat/)
  assert.match(fresh,/no longer apply/)
  assert.equal(f.state.pending,undefined)
  assert.equal(f.state.limits.hold,false)
  assert.equal(f.state.limits.allergens.size,0)
  assert.deepEqual(f.state.choices,[])
  assert.equal(f.cart.get('D0001'),1,'the server cart is unchanged')
  await f.send('yes').catch(()=>{})
  assert.deepEqual(f.argsFor('place_order'),[],'an old approval never survives a new chat')
  assert.equal(f.inputs.length,1,'only the original checkout consulted the model')
})

test('R31 · outside a hold, the model still decides and a partial name resolves only against the cart',async()=>{
  const f=fixture(1)
  f.cart.set('D0002',1)
  await f.send('remove the curry one',{tool:'add_to_cart',mode:'set',quantity:0})
  assert.deepEqual(f.argsFor('add_to_cart'),[{dish_id:'D0001',mode:'set',quantity:0,expected_version:1}])
  assert.equal(f.inputs.length,1)
})
