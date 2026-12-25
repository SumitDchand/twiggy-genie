// Synthetic users, reviewed v1 rows, domain services and the in-process MCP registry.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import type {UserContext,Dish,Restaurant} from '../../src/domain/types.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import {makeMemoryRepo} from './memoryRepo.ts'

const read=(p:string)=>JSON.parse(readFileSync(new URL('../../'+p,import.meta.url),'utf8'))
const dishes:Dish[]=read('twiggy_genie_v1/dishes.json').slice(0,25)
const restaurants:Restaurant[]=read('twiggy_genie_v1/restaurants.json').slice(0,1)
const base:UserContext={...read('src/domain/examples/slice1.json').fixture_users.u_example,
  userId:'restricted',allergens:[],budget:2000}
const other={...base,userId:'other'}
const peanut:UserContext={...base,allergens:['peanut']}
const fish:UserContext={...base,unrecognizedAllergens:['fish']}
const r={restaurant_id:'R001'}

function world(user:UserContext=base) {
  const repo=makeMemoryRepo({users:[user,other],restaurants,dishes})
  const commerce=createCommerceService(repo)
  let n=0
  const checkout=createCheckoutService(repo,{now:()=>new Date(1000)},()=>'example-'+ ++n)
  const registry=createMcpToolHandler({commerce,checkout})
  // Deliberately reuse an identity resolved BEFORE the allergy was saved.
  async function call(tool:string,args:object={},denial?:string) {
    const result=await registry.call(base,tool,args)
    assert.ok(result)
    assert.equal(result.isError,!!denial,tool)
    if(denial) assert.equal((result.structuredContent.error as {code:string}).code,denial,tool)
    return result.structuredContent
  }
  return {repo,commerce,checkout,call}
}

// R46 (D-17, owner rule): a recognised allergy blocks only dishes whose menu tags list it; every response carries the
// tag limit (active_restrictions.allergen_note) and never calls a dish safe. An unrecognised label still blocks all.
for(const [id,tags] of [['D0001',[]],['D0003',['gluten','tree_nut']]] as const) test('saved peanut versus untagged '+id+' (R46: allowed with the tag note)',async()=>{
  assert.deepEqual(dishes.find(d=>d.id===id)?.allergens,tags)
  const {repo,call}=world()
  repo.setProfile(peanut)
  const search=await call('search_restaurants',{include_closed:true})
  const found=search.restaurants as {top_dishes:{allergens:string[],allowed:boolean}[]}[]
  assert.ok(found.length>0)
  assert.ok(found.every(x=>x.top_dishes.every(d=>!d.allergens.includes('peanut'))))
  assert.match(String((search.active_restrictions as {allergen_note?:string}).allergen_note),/can't confirm every ingredient or kitchen cross-contact/)
  const menu=await call('get_menu',r)
  const rows=menu.dishes as {id:string,allowed:boolean,allergens:string[],blocked_reasons:{code:string}[]}[]
  assert.equal(rows.length,25)
  const tagged=rows.filter(d=>d.allergens.includes('peanut'))
  assert.ok(tagged.length>0 && tagged.every(d=>!d.allowed && d.blocked_reasons.some(b=>b.code==='ALLERGEN_CONFLICT')))
  assert.ok(rows.filter(d=>!d.allergens.includes('peanut')).every(d=>!d.blocked_reasons.some(b=>b.code==='ALLERGEN_CONFLICT'||b.code==='UNSUPPORTED_ALLERGEN')))
  assert.equal(rows.find(d=>d.id===id)?.allowed,true)
  assert.doesNotMatch(JSON.stringify([search,menu]),/\bsafe\b|allergen[- ]free/i)
  await call('add_to_cart',{dish_id:id})
  const cart=await call('view_cart')
  assert.equal(cart.checkout_blocked,false)
  const preview=await call('preview_order')
  assert.ok((preview.active_restrictions as {allergen_note?:string}).allergen_note)
  // MCP: placing with the previewed confirmation id is the user's yes to the summary that showed the note.
  assert.equal((await call('place_order',{confirmation_id:preview.confirmation_id})).status,'PLACED')
})

for(const [user,id,tags,code] of [
  [peanut,'D0010',['peanut'],'ALLERGEN_CONFLICT'],
  [fish,'D0001',[],'UNSUPPORTED_ALLERGEN'],
] as const) test('saved '+[...user.allergens,...user.unrecognizedAllergens]+' versus '+id,async()=>{
  assert.deepEqual(dishes.find(d=>d.id===id)?.allergens,tags)
  const {repo,commerce,checkout,call}=world()
  const line={dish_id:id}
  await call('add_to_cart',line)
  const {confirmation_id}=await call('preview_order')
  // Same revision forces actual eligibility re-evaluation, independent of version rejection.
  repo.setProfile(user)
  const searched=(await call('search_restaurants',{include_closed:true})).restaurants as {top_dishes:{allergens:string[]}[]}[]
  if (code==='UNSUPPORTED_ALLERGEN') assert.deepEqual(searched,[])
  else assert.ok(searched.every(x=>x.top_dishes.every(d=>!d.allergens.includes('peanut'))))
  const menu=await call('get_menu',r)
  const rows=menu.dishes as {id:string,allowed:boolean,allergens:string[],blocked_reasons:{code:string}[]}[]
  assert.equal(rows.length,25)
  assert.ok(rows.every(d=>code==='UNSUPPORTED_ALLERGEN'?!d.allowed:!d.allergens.includes('peanut')||!d.allowed))
  assert.equal(rows.find(d=>d.id===id)?.blocked_reasons[0]?.code,code)
  assert.doesNotMatch(JSON.stringify(rows),/\bsafe\b|allergen[- ]free/i)
  const cart=await call('view_cart')
  assert.equal(cart.checkout_blocked,true)
  await call('add_to_cart',line,code)
  await call('add_to_cart',{...line,mode:'set',expected_version:1,quantity:2},code)
  await call('add_to_cart',{...line,allergens:[]},'VALIDATION')
  await call('preview_order',{},code)
  await call('place_order',{confirmation_id},code)
  assert.equal((await commerce.addToCart(base,line)).ok,false)
  assert.equal((await checkout.previewOrder(base,{})).ok,false)
  assert.equal((await checkout.placeOrder(base,{confirmation_id})).ok,false)
  assert.deepEqual(repo.counts(),{orders:0,confirmations:1,challenges:0})
  assert.deepEqual((await repo.getCart(base.userId)).lines,[{dishId:id,quantity:1}])
  assert.deepEqual((await call('add_to_cart',{...line,mode:'set',expected_version:1,quantity:0})).items,[])
  // An unrecognised label keeps even an empty cart blocked; a recognised one blocks only the tagged lines.
  assert.equal((await call('view_cart')).checkout_blocked,code==='UNSUPPORTED_ALLERGEN')
  assert.ok((await commerce.addToCart(other,line)).ok)
})

test('a new allergy blocks challenge consumption and a revision bump invalidates approval',async()=>{
  const {call,repo}=world()
  await call('add_to_cart',{dish_id:'D0001',quantity:6})
  const {confirmation_id}=await call('preview_order')
  const result=await call('place_order',{confirmation_id},'RECONFIRMATION_REQUIRED')
  const {challenge_id}=(result.error as {challenge:{challenge_id:string}}).challenge
  // R46: an unrecognised label is the allergy that still blocks everything (a recognised one blocks tagged dishes).
  repo.setProfile(fish)
  await call('place_order',{confirmation_id,challenge_id},'UNSUPPORTED_ALLERGEN')
  repo.setProfile({...peanut,profileVersion:2})
  await call('place_order',{confirmation_id,challenge_id},'CONFIRMATION_MISMATCH')
  assert.deepEqual(repo.counts(),{orders:0,confirmations:1,challenges:1})
  assert.equal((await repo.getCart(base.userId)).lines[0]?.quantity,6)
})

test('tracking and cancellation remain accessible after an allergy is saved',async()=>{
  const {call,repo}=world()
  await call('add_to_cart',{dish_id:'D0001'})
  const {confirmation_id}=await call('preview_order')
  const {order_id}=await call('place_order',{confirmation_id})
  repo.setProfile(peanut)
  assert.equal((await call('track_order',{order_id})).status,'PLACED')
  assert.equal((await call('cancel_order',{order_id})).status,'CANCELLED')
})
