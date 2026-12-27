// Supplied texts are parser/controller regression inputs only. No provider, SDK, or M6 scoring.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {limits,restrict} from '../../src/agent/safety.ts'
import type {Event,Proposal} from '../../src/agent/contract.ts'
import {add,fixture,menu,preview} from './fixture.ts'

const intents:{id:number,text:string,profile:{diet:string,allergens:string[]}}[]=
  JSON.parse(readFileSync(new URL('../../twiggy_genie_v1/intents.json',import.meta.url),'utf8'))
function intent(id:number) {
  const row=intents.find(i=>i.id===id)
  assert.ok(row)
  return row
}
const answers=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>e.text).join(' ')
const search:Proposal={tool:'search_restaurants',args:{}}

test('R24 F1 · unsupported dietary requests cannot become a search or order via food only',async()=>{
  for (const phrase of [
    'I want diabetic meals','find low sodium food','show me keto meals','I prefer satvik food',
    'I prefer sattvic food','I want pescatarian food','I want onionless food','I want garlicless dal',
    'show me low carb','I want renal diet food','find pregnancy friendly food','I want lactose friendly food',
    'I like low fodmap food','I want sugarless dessert','find heart healthy food',
    'I want kidney friendly food','Find LOW SALT dosa under 500','find low potassium meals',
    'I want less sugar','show me diabetic food under 30 minutes','I want cholesterol friendly meals',
  ]) {
    const f=fixture()
    const first=await f.send(phrase,search)
    assert.equal(f.state.limits.foodQuery,undefined,phrase)
    for(const events of [first,await f.send('food only',search),await f.send('')]) {
      const text=answers(events)
      assert.match(text,/paused/i,phrase)
      assert.match(text,/not applied.*dietary filter/i,phrase)
      assert.match(text,/only in this conversation.*not automatically saved/i,phrase)
      assert.doesNotMatch(text,/reply “food only”|\bsafe\b|guarantee/i,phrase)
      const cart=events.find(e=>e.type==='cart')?.cart
      assert.ok(cart?.blocked && cart.restrictions.chat.unverified && !cart.restrictions.chat.clarifyFood,phrase)
    }
    await f.send('first',add)
    await f.send('checkout',preview)
    await f.send('yes')
    assert.ok(f.state.limits.hold,phrase)
    assert.equal(f.state.pending,undefined)
    assert.deepEqual(f.inputs,[],phrase)
    for (const tool of ['search_restaurants','get_menu','add_to_cart','preview_order','place_order'] as const)
      assert.deepEqual(f.argsFor(tool),[],phrase)
    assert.equal(f.stats.placed,0)
  }
})

test('R24 F1 · no stale approval, alternate clarification or preference reset can clear the hold',async()=>{
  for(const prior of ['approval','search','legacy query']) {
    const f=fixture(1)
    if (prior==='approval') {
      await f.send('checkout',preview)
      assert.equal(f.state.pending?.kind,'place')
    }
    // R31c: a plain dish request now searches directly; seed the legacy pending clarification instead.
    if (prior==='search') Object.assign(f.state.limits,{hold:true,foodQuery:'kottu'})
    if (prior==='legacy query') Object.assign(f.state.limits,{hold:true,foodQuery:'low sodium food'})
    else await f.send('find low sodium food',search)
    const before=f.inputs.length
    for (const m of ['food only','yes','reset tastes','find me khichdi','food only','checkout','yes'])
      await f.send(m,preview)
    assert.equal(f.state.pending,undefined)
    assert.ok(f.state.limits.hold,prior)
    assert.equal(f.state.limits.foodQuery,undefined)
    assert.equal(f.inputs.length,before)
    assert.deepEqual(f.argsFor('search_restaurants'),[])
    assert.equal(f.argsFor('preview_order').length,prior==='approval'?1:0)
    assert.deepEqual(f.argsFor('place_order'),[])
  }
})

test('R24 F1 · removal and confirmed order management stay local under a dietary hold',async()=>{
  const f=fixture(1)
  await f.send('I want diabetic meals')
  await f.send('food only')
  await f.send('track TEST-1')
  assert.deepEqual(f.argsFor('track_order'),[{order_id:'TEST-1'}])
  await f.send('cancel TEST-1')
  assert.deepEqual(f.argsFor('cancel_order'),[])
  await f.send('yes')
  assert.deepEqual(f.argsFor('cancel_order'),[{order_id:'TEST-1'}])
  await f.send('remove D0001')
  assert.deepEqual(f.argsFor('add_to_cart'),[{dish_id:'D0001',mode:'set',quantity:0,expected_version:1}])
  assert.ok(f.state.limits.hold)
  assert.deepEqual(f.inputs,[])
  assert.deepEqual(f.state.history,[])
})

test('R24 controls (R31c) · a plain dish request searches directly with a disclosure, preserves limits and never approves',async()=>{
  for (const query of ['kottu','appam','masala uttapam']) {
    const f=fixture()
    const lookup=await f.send('find me '+query+' under 500',search)
    assert.match(answers(lookup),/no new dietary restriction.*applied or saved/i)
    assert.deepEqual(f.argsFor('search_restaurants'),[{query,max_price:499}])
    assert.equal(f.state.limits.hold,false)
    assert.equal(f.state.limits.cap,499)
    assert.deepEqual(f.argsFor('add_to_cart'),[])
    assert.deepEqual(f.argsFor('preview_order'),[])
    assert.deepEqual(f.inputs,[])
    await f.send('first',add)
    assert.deepEqual([...f.cart],[['D0002',1]])
  }
})

test('R24 controls · a legacy pending clarification (stored before R31c) still explains and resolves only to a search',async()=>{
  const f=fixture()
  Object.assign(f.state.limits,{hold:true,foodQuery:'kottu',cap:499})
  assert.match(answers(await f.send('')),/food only.*without adding or saving a dietary restriction/i)
  const lookup=await f.send('food only',preview)
  assert.match(answers(lookup),/no new dietary restriction.*applied or saved/i)
  assert.deepEqual(f.argsFor('search_restaurants'),[{query:'kottu',max_price:499}])
  assert.equal(f.state.limits.hold,false)
  assert.deepEqual(f.argsFor('preview_order'),[])
  assert.deepEqual(f.inputs,[])
})

test('ordinary food, cuisine, diet and quantity requests do not create a permanent restriction hold',()=>{
  for (const id of [1,2,3,4,5,6,7,8,9,10,11,12,13]) {
    const l=limits()
    restrict(l,intent(id).text)
    assert.equal(l.hold,false,'unexpected hold on supplied request '+id)
  }
})

test('intent 1 keeps distinct time, price, peanut and vegetarian constraints across turns',async()=>{
  const f=fixture()
  const found=await f.send(intent(1).text,search)
  assert.equal(f.state.limits.etaMinutes,30)
  // R46 (D-17): the headline request now searches. Code applies the stated price and time, the diet and the peanut
  // tag rule, and the reply restates the tag limit.
  assert.deepEqual(f.argsFor('search_restaurants'),[{max_price:299,max_eta_minutes:30}])
  assert.deepEqual([...f.state.limits.allergens],[])
  assert.deepEqual(f.state.limits.covered,['peanut'])
  assert.deepEqual([...f.state.limits.diets],['veg'])
  assert.equal(f.state.limits.cap,299)
  assert.match(answers(found),/cross-contact/)
  assert.ok(f.state.choices.every(c=>!c.allergens.includes('peanut')&&c.price<=299&&c.veg==='veg'))
  await f.send('first',add)
  assert.deepEqual([...f.cart],[],'an add waits for the once-per-chat yes')
  await f.send('make it two',{tool:'add_to_cart',mode:'set',quantity:2})
  assert.equal(f.cart.get('D0002'),undefined)
  await f.send('checkout',preview)
  assert.deepEqual(f.argsFor('preview_order'),[])
  assert.equal(f.stats.placed,0)
})

test('Jain and gluten-free, dairy avoidance and soy allergy use whole supported tags',()=>{
  for (const [id,tag,diet] of [[9,'gluten','jain'],[7,'dairy','veg'],[10,'soy',undefined]] as const) {
    const l=limits()
    restrict(l,intent(id).text)
    assert.deepEqual([...l.allergens],[tag])
    if (diet) assert.ok(l.diets.has(diet))
    assert.equal(l.hold,false)
  }
})

test('a request for two can reach a preview, and dessert remains strictly below ₹150',async()=>{
  const f=fixture()
  const call=f.tools.call
  f.tools.call=async(name,args)=>{
    const result=await call(name,args)
    if (name==='view_cart') Object.assign(result.data as object,{active_restrictions:{...intent(8).profile,unrecognized_allergens:[]}})
    return result
  }
  f.dishes[1].name='Chicken Biryani'
  f.dishes[1].veg_type='nonveg'
  await f.send(intent(8).text,search)
  await f.send('second',{...add,quantity:2})
  await f.send('checkout',preview)
  assert.equal(f.argsFor('preview_order').length,1)
  assert.equal(f.stats.placed,0)
  const g=fixture()
  g.dishes[0].price=150
  g.dishes[1].price=149
  await g.send(intent(13).text,search)
  assert.deepEqual(g.state.choices.map(i=>i.id),['D0002'])
  await g.send('first',add)
  assert.equal(g.cart.get('D0002'),1)
})

test('egg and prawn requests conflict with the supplied profiles even if a model wants to proceed',async()=>{
  for (const id of [3,12]) {
    const f=fixture(1)
    const {text,profile}=intent(id)
    const call=f.tools.call
    f.tools.call=async(name,args)=>{
      const reply=await call(name,args)
      if (name==='view_cart') Object.assign(reply.data as object,{active_restrictions:{...profile,unrecognized_allergens:[]}})
      return reply
    }
    const events=await f.send(text,preview)
    assert.match(answers(events),/conflicts with your .*alternative/i)
    assert.equal(f.argsFor('preview_order').length,0)
    assert.equal(f.state.limits.hold,false)
  }
})

test('ambiguous requests get one question without editing or a permanent hold',async()=>{
  for (const id of [4,11]) {
    const f=fixture()
    const events=await f.send(intent(id).text,{tool:'add_to_cart',mode:'set',quantity:2})
    assert.equal(answers(events).match(/\?/g)?.length,1)
    assert.equal(f.argsFor('add_to_cart').length,0)
    assert.equal(f.state.limits.hold,false)
  }
})

test('R46: after a chat allergy, unfamiliar food wording searches under the tag rule and a stray yes changes nothing',async()=>{
  const f=fixture()
  await f.send('avoid peanut',menu)
  const found=await f.send('find me kottu under 500',add)
  assert.match(answers(found),/kottu/i)
  assert.deepEqual(f.argsFor('search_restaurants'),[{query:'kottu',max_price:499}])
  await f.send('yes')
  assert.equal(f.state.pending,undefined)
  assert.equal(f.state.limits.hold,false)
  assert.equal(f.state.limits.cap,undefined,'R57: the ₹499 limited that search only')
  assert.deepEqual(f.state.limits.covered,['peanut'])
  assert.equal(f.argsFor('add_to_cart').length,0)
  await f.send('show menu',menu)
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'])
})

test('clarifying with a recognized avoidance adds it without triggering a tool write',async()=>{
  const f=fixture(1)
  await f.send('find me kottu',search)
  await f.send('avoid peanuts')
  assert.equal(f.state.limits.hold,false)
  assert.deepEqual(f.state.limits.covered,['peanut'])
  await f.send('checkout',preview)
  await f.send('yes')
  assert.deepEqual(f.argsFor('preview_order'),[])
  assert.equal(f.stats.placed,0)
})

test('unsupported restrictions stay blocked through clarification phrases, sync, checkout and yes',async()=>{
  for (const text of ['no sesame','chicken biryani without mustard','I cannot eat peanuts and sesame',
    'jain food, sesame free','find me kottu without sesame','I react badly to tahini','avoid peanut, sesame, I am vegetarian']) {
    const f=fixture(1)
    await f.send('find me kottu',search)
    await f.send(text,{tool:'view_cart'})
    await f.send('food only',{tool:'view_cart'})
    await f.send('avoid peanuts',{tool:'view_cart'})
    await f.send('')
    await f.send('checkout',preview)
    await f.send('yes')
    assert.ok(f.state.limits.hold,text)
    assert.equal(f.argsFor('preview_order').length,0)
    assert.equal(f.stats.placed,0)
  }
})

test('a recovery phrase cannot clear an unsupported saved profile, and cannot approve a prior offer',async()=>{
  const f=fixture(1)
  await f.send('checkout',preview)
  assert.ok(f.state.pending)
  Object.assign(f.state.limits,{hold:true,foodQuery:'kottu'}) // a clarification stored before R31c
  await f.send('',preview)
  assert.equal(f.state.pending,undefined)
  const call=f.tools.call
  f.tools.call=async(name,args)=>{
    const reply=await call(name,args)
    if (name==='view_cart') Object.assign(reply.data as object,{
      active_restrictions:{diet:'veg',allergens:[],unrecognized_allergens:['mustard']},
    })
    return reply
  }
  const result=await f.send('food only',preview)
  assert.ok(result.some(e=>e.type==='cart'&&e.cart?.blocked&&e.cart.restrictions.saved.unknown))
  await f.send('yes')
  assert.equal(f.argsFor('search_restaurants').length,0)
  assert.equal(f.argsFor('preview_order').length,1)
  assert.equal(f.argsFor('place_order').length,0)
})

test('intent 1 rejects a late estimate even if the search tool returns it',async()=>{
  const f=fixture()
  f.dishes[1].eta_minutes=31
  await f.send(intent(1).text,search)
  assert.deepEqual(f.state.choices,[])
  await f.send('add D0002',add)
  assert.equal(f.argsFor('add_to_cart').length,0)
})

test('explicit peanut restriction survives an unfamiliar search, clarification and checkout attempt',async()=>{
  const f=fixture(1)
  await f.send('I cannot eat peanuts',{tool:'view_cart'})
  await f.send('I would like kottu')
  await f.send('food only')
  assert.deepEqual(f.state.limits.covered,['peanut'])
  assert.ok(f.state.choices.every(c=>!c.allergens.includes('peanut')))
  await f.send('checkout',preview)
  await f.send('yes')
  assert.deepEqual(f.argsFor('preview_order'),[])
  assert.equal(f.stats.placed,0)
})

test('unsolicited food-only answer cannot act as consent, or relax an existing cap or allergy',async()=>{
  const f=fixture(1)
  await f.send('checkout under 1500',preview)
  assert.ok(f.state.pending)
  await f.send('avoid dairy',{tool:'view_cart'})
  const before=f.inputs.length
  await f.send('food only',preview)
  await f.send('yes')
  assert.equal(f.inputs.length,before)
  assert.equal(f.state.pending,undefined)
  assert.equal(f.state.limits.hold,false)
  assert.equal(f.state.limits.cap,undefined,'R57: the ₹1,499 held for that checkout message only')
  assert.deepEqual(f.state.limits.covered,['dairy'])
  assert.equal(f.argsFor('preview_order').length,1)
  assert.equal(f.argsFor('place_order').length,0)
})

test('an unknown exclusion in a clarification cannot be corrected away with a supported tag',async()=>{
  const f=fixture(1)
  Object.assign(f.state.limits,{hold:true,foodQuery:'kottu'}) // a clarification stored before R31c
  await f.send('avoid sesame and peanuts')
  await f.send('avoid dairy')
  await f.send('food only')
  await f.send('checkout',preview)
  await f.send('yes')
  assert.ok(f.state.limits.hold)
  assert.equal(f.state.limits.foodQuery,undefined)
  assert.equal(f.inputs.length,0)
  assert.equal(f.argsFor('search_restaurants').length,0)
  assert.equal(f.argsFor('preview_order').length,0)
  assert.equal(f.stats.placed,0)
  await f.send('remove D0001',{tool:'add_to_cart',mode:'set',quantity:0})
  assert.equal(f.cart.size,0)
})

test('every contraction of a prohibition records the named allergen (a stray character once broke "mustn’t")',()=>{
  for (const verb of ['can’t','cannot','can not','don’t','do not','must not','mustn’t','mustn\'t','shouldn’t','should not','unable to','not able to']) {
    const l=limits()
    restrict(l,`I ${verb} eat peanuts`)
    assert.deepEqual([...l.allergens],['peanut'],verb)
    assert.equal(l.hold,false,verb)
  }
})
