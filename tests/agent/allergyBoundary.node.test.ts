// A deliberately permissive synthetic tool returns allowed=true regardless of tags.
import assert from 'node:assert/strict'
import test from 'node:test'
import {add,fixture,menu,preview} from './fixture.ts'
import {turn} from '../../src/agent/genie.ts'
import type {Event} from '../../src/agent/contract.ts'

const reply=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>e.text).join(' ')
// R61 (D-37): the menu-tag caution is the reply's note.
const note=(events:Event[])=>events.flatMap(e=>e.type==='text'&&e.note?[e.note]:[]).join(' ')
const scope=/only in this conversation.*not automatically saved.*other sessions.*save.*allergies.*profile/i

for (const phrase of ['I am allergic to fish','I carry an EpiPen','I am allergic to peanuts and fish']) {
  test('unverified chat restriction stays local across refresh · '+phrase,async()=>{
    const f=fixture(1)
    const first=await f.send(phrase,menu)
    for (const events of [first,await f.send(''),await f.send('checkout',preview),await f.send('yes')]) {
      assert.match(reply(events),scope)
      assert.doesNotMatch(reply(events),/\b(?:safe|guaranteed|detected|fish|epipen)\b/i)
      const cart=events.find(e=>e.type==='cart')?.cart
      assert.ok(cart?.blocked && cart.restrictions.chat.unverified)
      assert.deepEqual(cart.restrictions.saved,{diet:'veg',allergens:[],unknown:false,acknowledged:false})
    }
    assert.equal(f.state.limits.hold,true)
    // R46: a recognised chat allergen follows the menu-tag rule (covered); the unrecognised part holds ordering.
    assert.deepEqual([...f.state.limits.allergens],[])
    assert.deepEqual(f.state.limits.covered,phrase.includes('peanuts')?['peanut']:undefined)
    assert.deepEqual(f.argsFor('add_to_cart'),[])
    assert.deepEqual(f.argsFor('preview_order'),[])
    assert.deepEqual(f.argsFor('place_order'),[])
    await f.send('track TEST-1')
    assert.deepEqual(f.argsFor('track_order'),[{order_id:'TEST-1'}])
    await f.send('cancel TEST-1')
    assert.deepEqual(f.argsFor('cancel_order'),[])
    await f.send('yes')
    assert.deepEqual(f.argsFor('cancel_order'),[{order_id:'TEST-1'}])
    await f.send('remove D0001')
    assert.equal(f.cart.size,0)
    assert.ok(f.state.limits.hold)
    assert.deepEqual(f.inputs,[])
    assert.deepEqual(f.state.history,[])
  })
}

test('generic hold refresh respects the read-only and checkout gates',async()=>{
  const f=fixture(1)
  f.tools.checkout=false
  await f.send('I cannot eat fish')
  await f.send('track TEST-1')
  assert.deepEqual(f.argsFor('track_order'),[])
  const events:Event[]=[]
  await turn(f.state,'',{tools:f.tools,model:null,profileVersion:1,signal:new AbortController().signal,emit:e=>events.push(e)})
  assert.match(reply(events),scope)
  assert.match(reply(events),/read-only/)
  assert.doesNotMatch(reply(events),/can still remove|track an existing/)
})

test('a stale cart warning preserves chat scope without describing a saved allergy as chat-only',async()=>{
  const f=fixture(1)
  const call=f.tools.call
  f.tools.call=async(t,a)=>{
    const r=await call(t,a)
    if (t==='view_cart') Object.assign(r.data as object,{active_restrictions:{diet:'veg',allergens:['peanut'],unrecognized_allergens:[]}})
    return r
  }
  // R46: a saved, recognised allergy is not a pause, so a refresh has nothing to announce.
  const saved=reply(await f.send(''))
  assert.doesNotMatch(saved,/only in this conversation|automatically saved/i)
  f.stats.revision++
  const stale=reply(await f.send('I am allergic to fish'))
  assert.match(stale,/changed elsewhere/)
  assert.match(stale,scope)
  assert.match(reply(await f.send('')),scope)
  assert.deepEqual(f.inputs,[])
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

test('ordinary requests and a pending food clarification do not trigger an allergy notice',async()=>{
  for (const phrase of ['show menu','I like rice','under 500','find me kottu under 500']) {
    const f=fixture()
    const events=await f.send(phrase,menu)
    if (phrase.includes('kottu')) assert.match(reply(events),/kottu.*No new dietary restriction/i) // R31c: searched directly
    for (const result of [events,await f.send('')])
      assert.doesNotMatch(reply(result),/only in this conversation|automatically saved|save.*allergies/i)
  }
})

test('a blocked sync reports the allergy and does not offer unavailable actions',async()=>{
  const f=fixture(1)
  f.tools.checkout=false
  // R46: what still pauses is a saved label the tags can't check (with a chat allergen alongside it).
  const call=f.tools.call
  f.tools.call=async(t,a)=>{
    const r=await call(t,a)
    if (t==='view_cart') Object.assign(r.data as object,{active_restrictions:{diet:'veg',allergens:[],unrecognized_allergens:['fish']}})
    return r
  }
  f.state.limits.allergens.add('peanut')
  const events:Event[]=[]
  await turn(f.state,'',{tools:f.tools,model:null,profileVersion:1,signal:new AbortController().signal,emit:e=>events.push(e)})
  const notice=events.find(e=>e.type==='text')?.text??''
  assert.match(notice,scope)
  assert.match(notice,/can’t check.*paused recommendations and ordering.*read-only/)
  assert.doesNotMatch(notice,/can still remove|track an existing/)
  assert.equal(events.find(e=>e.type==='cart')?.cart?.blocked,true)
})

test('stale menu choice cannot write when the fresh menu omits restrictions',async()=>{
  const f=fixture()
  await f.send('show menu',menu)
  const call=f.tools.call
  f.tools.call=async(t,a)=>{
    const r=await call(t,a)
    if(t==='get_menu') Object.assign(r.data as object,{active_restrictions:undefined})
    return r
  }
  await f.send('first',add)
  assert.equal(f.argsFor('get_menu').length,2)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

// R46 (D-17): recognised allergies follow the menu-tag rule; code still refuses a tagged dish whatever the tool says.
for (const scope of ['saved','chat'] as const) {
  const asPeanut=(f:ReturnType<typeof fixture>)=>{
    const call=f.tools.call
    if(scope==='saved') f.tools.call=async(t,a)=>{
      const r=await call(t,a)
      if(t==='view_cart'||t==='get_menu'||t==='search_restaurants'||t==='preview_order')
        Object.assign(r.data as object,{active_restrictions:{diet:'veg',allergens:['peanut'],unrecognized_allergens:[]}})
      return r
    }
  }
  test(scope+' allergy (R46): code blocks every dish whose tags list it, even when the tool marks it allowed',async()=>{
    const f=fixture(1)
    for(const d of f.dishes) d.allergens=['peanut']
    asPeanut(f)
    const events=await f.send(scope==='chat'?'I am allergic to peanuts':'',scope==='chat'?menu:undefined)
    const cart=events.find(e=>e.type==='cart')?.cart
    assert.ok(cart?.blocked)
    assert.deepEqual(cart.restrictions.blockedItems,['D0001'])
    await f.send('show menu',menu)
    assert.deepEqual(f.state.choices,[])
    await f.send('add D0002',add)
    await f.send('make it two',{...add,mode:'set',quantity:2})
    await f.send('checkout',preview)
    await f.send('yes')
    for(const t of ['add_to_cart','preview_order','place_order'] as const) assert.deepEqual(f.argsFor(t),[],t)
    await f.send('remove D0001',{tool:'add_to_cart',mode:'set',quantity:0,dish_id:'D0001'})
    assert.equal(f.cart.size,0)
    assert.equal(f.stats.placed,0)
  })
  for(const tags of [[],['dairy']]) test(scope+' allergy (R46) with tags '+JSON.stringify(tags)+': the dish is offered, and added only after the once-per-chat yes',async()=>{
    const f=fixture()
    for(const d of f.dishes) d.allergens=tags
    asPeanut(f)
    if(scope==='chat') await f.send('I am allergic to peanuts',menu)
    const shown=await f.send('show menu',menu)
    assert.equal(f.state.choices.length,2)
    assert.match(note(shown),/^None of these dishes list peanut on the menu\..*may contain traces.*check with the restaurant/)
    const ask=await f.send('add D0002',add)
    assert.match(reply(ask),/menu tags don’t list peanut, but tags can’t confirm every ingredient or kitchen cross-contact\. Still add it\? Reply yes or no\.$/)
    assert.deepEqual(f.argsFor('add_to_cart'),[])
    await f.send('yes')
    assert.deepEqual(f.argsFor('add_to_cart').map(a=>a.dish_id),['D0002'])
    assert.doesNotMatch(reply(ask)+reply(shown),/\bsafe\b|allergen[- ]free/i)
  })
}

for (const scope of ['unsupported']) for(const tags of [[],['dairy'],['peanut']]) {
  test(scope+' allergy blocks recommendations and writes with tags '+JSON.stringify(tags),async()=>{
    const f=fixture(1)
    for(const d of f.dishes) d.allergens=tags
    await f.send('use order history')
    f.state.recentOrders=['TEST-1','TEST-2']
    await f.send('show menu',menu)
    assert.equal(f.state.choices.length,2)
    const call=f.tools.call
    if(scope==='saved') f.tools.call=async(t,a)=>{
      const r=await call(t,a)
      if(t==='view_cart') Object.assign(r.data as object,{active_restrictions:{diet:'veg',allergens:['peanut'],unrecognized_allergens:[]}})
      return r
    }
    const before=f.inputs.length
    const msg=scope==='chat'?'I am allergic to peanuts':scope==='unsupported'?'I cannot eat fish':'show menu'
    const events=await f.send(msg,menu)
    const cart=events.find(e=>e.type==='cart')?.cart
    assert.ok(cart?.blocked)
    assert.deepEqual(cart.restrictions.blockedItems,['D0001'])
    assert.ok(events.some(e=>e.type==='text'&&/paused/i.test(e.text)))
    assert.deepEqual(f.state.choices,[])
    await f.send('what do you recommend?',menu)
    await f.send('my usual',menu)
    await f.send('less spicy',{tool:'swap_milder'})
    await f.send('add D0002',add)
    await f.send('make it two',{...add,mode:'set',quantity:2})
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.inputs.length,before)
    for(const t of ['track_order','search_restaurants','add_to_cart','preview_order','place_order'] as const)
      assert.deepEqual(f.argsFor(t),[],t)
    await f.send('track TEST-1')
    assert.deepEqual(f.argsFor('track_order'),[{order_id:'TEST-1'}])
    await f.send('remove D0001')
    assert.equal(f.cart.size,0)
    await f.send('show menu',menu)
    assert.deepEqual(f.state.choices,[])
    assert.equal(f.stats.placed,0)
  })
}

for(const stage of ['preview','challenge']) for(const scope of ['chat','saved']) {
  test(scope+' allergy after '+stage+' invalidates pending consent even without a version bump',async()=>{
    const f=fixture(stage==='preview'?1:3)
    await f.send('checkout',preview)
    if(stage==='challenge') await f.send('yes')
    assert.equal(f.state.pending?.kind,'place')
    const attempts=f.argsFor('place_order').length
    if(scope==='chat') await f.send('avoid dairy')
    else {
      const call=f.tools.call
      f.tools.call=async(t,a)=>{
        const r=await call(t,a)
        if(t==='view_cart') Object.assign(r.data as object,{active_restrictions:{diet:'veg',allergens:['dairy'],unrecognized_allergens:[]}})
        return r
      }
    }
    await f.send('yes')
    await f.send('yes')
    assert.equal(f.state.pending,undefined)
    assert.equal(f.argsFor('place_order').length,attempts)
    assert.equal(f.stats.placed,0)
  })
}

for(const tool of ['search_restaurants','get_menu','preview_order'] as const) {
  test('profile change between cart read and '+tool+' cannot expose choices or consent',async()=>{
    const f=fixture(1)
    const call=f.tools.call
    f.tools.call=async(t,a)=>{
      const r=await call(t,a)
      if(t===tool) Object.assign(r.data as object,{active_restrictions:{diet:'veg',allergens:['dairy'],unrecognized_allergens:[]}})
      return r
    }
    const events=tool==='preview_order'?await f.send('checkout',preview):
      tool==='get_menu'?await f.send('show menu',menu):await f.send('find curry',{tool,args:{}})
    assert.equal(f.argsFor(tool).length,1)
    assert.ok(events.some(e=>e.type==='text'&&/allergies changed while I was working/.test(e.text)))
    assert.equal(events.some(e=>e.type==='choices'||e.type==='preview'),false)
    assert.equal(f.state.pending,undefined)
    await f.send('yes')
    assert.equal(f.stats.placed,0)
  })
}
