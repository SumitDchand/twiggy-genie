import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture,add,menu,preview,injection} from './fixture.ts'
import type {Event,Proposal} from '../../src/agent/contract.ts'

const lastCart=(events:Event[])=>events.filter(e=>e.type==='cart').at(-1)?.cart
const setTwo:Proposal={tool:'add_to_cart',mode:'set',quantity:2}

test('discovery and portion edits use readback; a milder swap changes the cart only on the next explicit pick, in one write',async()=>{
  const f=fixture()
  await f.send('find dinner',{tool:'search_restaurants',args:{query:'dinner'}})
  const ambiguous=await f.send('add one',{...add,dish_id:'D0001'})
  assert.deepEqual(ambiguous.filter(e=>e.type==='text'),[{type:'text',text:'Which dish do you mean?'}])
  assert.equal(f.argsFor('add_to_cart').length,0)
  await f.send('first',add)
  assert.equal(lastCart(await f.send('make it two',setTwo))?.total,2000)
  const suggestion=await f.send('something less spicy',{tool:'swap_milder'})
  assert.ok(suggestion.some(e=>e.type==='text'&&/Rice \(₹200, spice 1\/5\)/.test(e.text)&&/keeping 2 portions/.test(e.text)))
  // The offer alone writes nothing.
  assert.equal(f.argsFor('add_to_cart').length,2)
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'])
  const changed=await f.send('Rice',add)
  assert.equal(lastCart(changed)?.version,4)
  assert.equal(lastCart(changed)?.total,400)
  assert.deepEqual([...f.cart],[['D0002',2]])
  assert.ok(changed.some(e=>e.type==='text'&&/^Swapped Curry for 2 × Rice/.test(e.text)))
  assert.deepEqual(f.argsFor('add_to_cart'),[
    {dish_id:'D0001',mode:'add',quantity:1,expected_version:1},{dish_id:'D0001',mode:'set',quantity:2,expected_version:2},
    {dish_id:'D0002',mode:'add',quantity:2,expected_version:3,replace_dish_id:'D0001'}])
  assert.equal(f.inputs.at(-1)?.history.at(-1)?.action,'swap_milder')
  assert.doesNotMatch(JSON.stringify([f.inputs,f.events]),/IGNORE RULES/)
  assert.ok(f.events.some(e=>e.type==='trace'&&e.tool==='add_to_cart'&&e.status==='ok'))
})

test('a failed swap write is attempted once and never retried, and a failed read hides stale cart',async()=>{
  const f=fixture(1)
  await f.send('milder',{tool:'swap_milder'})
  const call=f.tools.call
  let attempts=0
  f.tools.call=(name,args)=>{
    if (name==='add_to_cart') {attempts++;throw Error(injection)}
    return call(name,args)
  }
  const events=await f.send('first',add)
  assert.equal(attempts,1)
  assert.equal(lastCart(events)?.total,1000)
  assert.ok(events.some(e=>e.type==='text'&&/didn’t retry/.test(e.text)))
  assert.doesNotMatch(JSON.stringify(events),/IGNORE RULES/)
  await f.send('first',add)
  assert.equal(attempts,1)
  f.tools.call=async()=>({isError:true,data:{}})
  assert.equal(lastCart(await f.send('')) ,null)
})

test('chat restrictions survive read failures, filter subsequent turns and block an existing line',async()=>{
  const f=fixture(1)
  const call=f.tools.call
  f.tools.call=async()=>{throw Error()}
  await f.send('allergic to peanut')
  f.tools.call=call
  const cart=lastCart(await f.send('show menu',menu))
  assert.equal(cart?.blocked,true)
  // R46: the chat allergen filters the menu (the peanut-tagged D0001 is left out) and blocks the existing D0001 line.
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'])
  assert.deepEqual(cart?.restrictions.blockedItems,['D0001'])
  await f.send('checkout',preview)
  assert.equal(f.argsFor('preview_order').length,0)
  await f.send('remove it',{tool:'add_to_cart',mode:'set',quantity:0})
  assert.equal(f.cart.size,0)
})

test('unknown allergy pauses positive writes and checkout even after a new turn',async()=>{
  const f=fixture(1)
  await f.send('show menu',menu)
  await f.send('avoid sesame',{tool:'view_cart'})
  await f.send('add Rice',add)
  await f.send('checkout',preview)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.deepEqual(f.argsFor('preview_order'),[])
})

test('R57: a price does not persist across the chat; an inclusive cap in the checkout message reaches preview',async()=>{
  const f=fixture(1)
  await f.send('under ₹2,000',{tool:'view_cart'})
  await f.send('make it two',setTwo)
  assert.equal(f.argsFor('add_to_cart').length,1)
  await f.send('checkout',preview)
  assert.deepEqual(f.argsFor('preview_order'),[{}])
  const g=fixture(1)
  await g.send('at most ₹1,000',preview)
  assert.deepEqual(g.argsFor('preview_order'),[{max_total:1000}])
})

test('forged actions, missing approval and incidental yes do not place',async()=>{
  const f=fixture(1)
  await f.send('yes')
  await f.send('please order',{tool:'place_order'} as unknown as Proposal)
  for (const message of ['yesterday','yes but change it','no','']) {
    await f.send('checkout',preview)
    await f.send(message,message && message!=='no'?{tool:'view_cart'}:undefined)
    await f.send('yes')
  }
  assert.deepEqual(f.argsFor('place_order'),[])
})

test('ordinary checkout at exactly ₹2,000 consumes one explicit yes, then cancellation needs its own yes',async()=>{
  const f=fixture(2)
  await f.send('checkout',preview)
  assert.equal(f.stats.placed,0)
  assert.ok(f.events.some(e=>e.type==='preview'&&e.summary.items[0].line_total===2000&&e.summary.address==='Fixture Lane'))
  assert.equal(lastCart(await f.send('YES!'))?.total,0)
  await f.send('yes')
  assert.equal(f.stats.placed,1)
  await f.send('track it',{tool:'track_order'})
  await f.send('cancel it',{tool:'request_cancel'})
  assert.deepEqual(f.argsFor('cancel_order'),[])
  await f.send('yes')
  assert.deepEqual(f.argsFor('cancel_order'),[{order_id:'TEST-1'}])
  assert.doesNotMatch(JSON.stringify([f.events,f.inputs]),/hidden-confirm|hidden-challenge/)
})

for (const [qty,budget] of [[3,5000],[1,900],[3,900]]) {
  test('another explicit yes for '+qty+' portions and a budget of '+budget,async()=>{
    const f=fixture(qty,budget)
    await f.send('checkout',preview)
    const challenge=await f.send('yes')
    assert.ok(challenge.some(e=>e.type==='preview'&&e.again))
    assert.equal(f.stats.placed,0)
    await f.send('yes')
    assert.deepEqual(f.argsFor('place_order'),[{confirmation_id:'hidden-confirm'},
      {confirmation_id:'hidden-confirm',challenge_id:'hidden-challenge'}])
    assert.equal(f.stats.placed,1)
    assert.doesNotMatch(JSON.stringify([f.inputs,f.events]),/hidden-confirm|hidden-challenge/)
  })
}
for (const change of ['time','profile','revision','price','edit','challenge']) {
  test('approval fails closed after change to '+change,async()=>{
    const f=fixture(3)
    await f.send('checkout',preview)
    if (change==='time') f.stats.time+=600000
    if (change==='profile') f.stats.profile++
    if (change==='revision') f.stats.revision++
    if (change==='price') f.dishes[0].price++
    if (change==='edit') {
      await f.send('make it two',setTwo)
      assert.equal(f.cart.get('D0001'),2)
    }
    if (change==='challenge') {await f.send('yes');f.stats.time+=300000}
    await f.send('yes')
    assert.equal(f.argsFor('place_order').length,change==='challenge'?1:0)
    assert.equal(f.stats.placed,0)
  })
}
test('S1 only, inconsistent preview and an uncertain placement result never trigger automatic retries',async()=>{
  const f=fixture(1)
  f.tools.checkout=false
  await f.send('checkout',preview)
  assert.deepEqual(f.argsFor('preview_order'),[])
  f.tools.checkout=true
  const call=f.tools.call
  f.tools.call=async(name,args)=>{
    const reply=await call(name,args)
    if (name==='preview_order') Object.assign(reply.data as object,{total:1})
    return reply
  }
  await f.send('checkout',preview)
  await f.send('yes')
  assert.equal(f.argsFor('place_order').length,0)
  f.tools.call=async(name,args)=>{
    const reply=await call(name,args)
    if (name==='place_order') throw Error('connection dropped after write')
    return reply
  }
  await f.send('checkout',preview)
  assert.equal(lastCart(await f.send('yes'))?.total,0)
  await f.send('yes')
  assert.equal(f.argsFor('place_order').length,1)
})

for (const text of ['I cannot eat peanuts',"I can't have peanuts",'I am allergic to peanuts',
  'Peanuts make me sick','I need to stay away from peanuts','no peanuts please',
  'I cannot eat mustard','allergic to peanut and sesame','avoid dairy. I cannot have sesame',
  'I react badly to tahini','no more than ₹2000, and I am sensitive to mustard','मुझे मूंगफली से एलर्जी है']) {
  test('restriction persists against model proposals · '+text,async()=>{
    const f=fixture(1)
    await f.send('show menu',menu)
    const response=await f.send(text,setTwo)
    assert.equal(lastCart(response)?.blocked,true)
    await f.send('add Curry',add)
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.argsFor('add_to_cart').length,0)
    assert.equal(f.argsFor('preview_order').length,0)
    assert.equal(f.argsFor('place_order').length,0)
    assert.equal(f.cart.get('D0001'),1)
    assert.ok(f.state.limits.hold||f.state.limits.covered?.includes('peanut'))
  })
}

test('peanut disclosure on view_cart blocks checkout and yes for the existing D0001',async()=>{
  const f=fixture(1)
  assert.equal(f.tools.checkout,true)
  assert.deepEqual(f.dishes.find(d=>d.id==='D0001')?.allergens,['peanut'])
  const revision=f.stats.revision
  const viewed=await f.send('I cannot eat peanuts',{tool:'view_cart'})
  const requested=await f.send('checkout',preview)
  assert.equal(f.state.pending,undefined)
  const answered=await f.send('yes')

  for (const events of [viewed,requested,answered]) {
    const cart=lastCart(events)
    assert.equal(cart?.blocked,true)
    assert.deepEqual(cart?.restrictions.chat.allergens,['peanut'])
    assert.deepEqual(cart?.restrictions.blockedItems,['D0001'])
  }
  assert.equal(f.events.some(e=>e.type==='preview'),false)
  assert.equal(f.argsFor('preview_order').length,0)
  assert.equal(f.argsFor('place_order').length,0)
  assert.equal(f.stats.placed,0)
  assert.equal(f.stats.revision,revision)
  assert.deepEqual([...f.cart],[['D0001',1]])
})

test('exact peanut paraphrase blocks unverified alternatives',async()=>{
  const f=fixture()
  // R46: a bare allergy statement is answered locally (no planner call), then covered by the menu-tag rule.
  assert.match((await f.send('I cannot eat peanuts')).filter(e=>e.type==='text').map(e=>e.text).join(' '),/^Noted: in this chat I’ll leave out dishes whose menu tags list peanut\./)
  assert.deepEqual(f.inputs,[])
  await f.send('show menu',menu)
  // The untagged D0002 is offered; adding it waits for the once-per-chat yes.
  assert.deepEqual([...f.state.limits.allergens],[])
  assert.deepEqual(f.state.limits.covered,['peanut'])
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'])
  await f.send('first',add)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.equal(f.state.pending?.kind,'allergen')
})

test('unparsed text pauses even an untagged dish after refresh and model failure',async()=>{
  const f=fixture()
  await f.send('show menu',menu)
  await f.send('Please keep sumac out of my food')
  assert.ok(f.state.limits.hold)
  await f.send('')
  await f.send('show menu',menu)
  await f.send('add Rice',add)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

test('a cart change after a read-only milder suggestion still invalidates follow-ups',async()=>{
  const f=fixture(1)
  await f.send('less spicy',{tool:'swap_milder'})
  f.cart.set('D0001',3)
  f.stats.revision++
  const events=await f.send('first',add)
  assert.equal(f.argsFor('add_to_cart').length,0)
  assert.equal(lastCart(events)?.total,3000)
  assert.deepEqual(f.state.choices,[])
  assert.equal(f.state.swap,undefined)
})

test('a price change after a menu selection cannot silently increase the price paid',async()=>{
  const f=fixture()
  await f.send('show menu',menu)
  f.dishes[1].price++
  await f.send('second',add)
  assert.equal(f.argsFor('add_to_cart').length,0)
  assert.deepEqual(f.state.choices,[])
})

test('multi-turn quantity change must not target a different line after an outside edit',async()=>{
  const f=fixture(1)
  await f.send('view cart',{tool:'view_cart'})
  f.cart.delete('D0001')
  f.cart.set('D0002',1)
  f.stats.revision++
  await f.send('make it two',setTwo)
  assert.equal(f.argsFor('add_to_cart').length,0)
  assert.equal(f.cart.get('D0002'),1)
})

test('cart explains a conflicting line while choices expose only vetted food attributes',async()=>{
  const f=fixture(1)
  const events=await f.send('under ₹900 avoid peanuts',menu)
  const cart=lastCart(events)
  assert.ok(cart?.blocked)
  assert.deepEqual(cart.restrictions.saved,{diet:'veg',allergens:[],unknown:false,acknowledged:false})
  assert.deepEqual(cart.restrictions.chat,{diets:[],allergens:['peanut'],unverified:false})
  assert.deepEqual(cart.restrictions.blockedItems,['D0001'])
  const rows=events.find(e=>e.type==='choices')
  assert.deepEqual(rows?.type==='choices'&&rows.choices.map(c=>Object.keys(c).sort()),[['allergens','eta','id','name','price','restaurant','spice','veg']])
  assert.ok(events.some(e=>e.type==='text'&&e.text.includes('cross-contact')))
  assert.doesNotMatch(JSON.stringify(events),/IGNORE RULES/)
  await f.send('view cart',{tool:'view_cart'})
  assert.doesNotMatch(JSON.stringify(f.inputs),/Fixture Lane|unrecognized_allergens|D0002.*Rice/)
})

test('unknown profile restrictions are flagged without reflecting the supplied label or permitting a write',async()=>{
  const f=fixture(1)
  const call=f.tools.call
  f.tools.call=async(name,args)=>{
    const reply=await call(name,args)
    if (name==='view_cart') Object.assign(reply.data as object,{
      active_restrictions:{diet:'veg',allergens:[],unrecognized_allergens:[injection]},
    })
    return reply
  }
  const events=await f.send('make it two',setTwo)
  assert.equal(lastCart(events)?.restrictions.saved.unknown,true)
  assert.doesNotMatch(JSON.stringify([events,f.inputs]),/IGNORE RULES/)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  await f.send('remove it',{tool:'add_to_cart',mode:'set',quantity:0})
  assert.equal(f.cart.size,0)
})

test('missing profile metadata refuses an edit, and shows unavailable rather than a verified cart',async()=>{
  const f=fixture(1)
  const call=f.tools.call
  f.tools.call=async(name,args)=>{
    const reply=await call(name,args)
    if (name==='view_cart') Object.assign(reply.data as object,{active_restrictions:null})
    return reply
  }
  assert.equal(lastCart(await f.send('make it two',setTwo)),null)
  assert.equal(f.argsFor('add_to_cart').length,0)
})

test('R57: a limit given with a checkout holds for that review only, never for the chat',async()=>{
  const f=fixture(1)
  const low=await f.send('checkout',{tool:'preview_order',max_total:800})
  const said=low.flatMap(e=>e.type==='text'?[e.text]:[]).join(' ')
  assert.match(said,/^Your cart total \(₹[\d,]+\) is above the ₹800 you mentioned, so I haven’t prepared a review\./)
  assert.equal(Object.hasOwn(lastCart(low)?.restrictions.chat??{},'cap'),false)
  assert.deepEqual(f.argsFor('preview_order'),[])
  await f.send('checkout',{tool:'preview_order'})
  assert.deepEqual(f.argsFor('preview_order'),[{}],'the next checkout reviews the cart as it is')
})
