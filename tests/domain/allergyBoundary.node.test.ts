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

for(const [user,id,tags,code] of [
  [peanut,'D0001',[],'UNSUPPORTED_ALLERGEN'],
  [peanut,'D0003',['gluten','tree_nut'],'UNSUPPORTED_ALLERGEN'],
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
  assert.deepEqual((await call('search_restaurants',{include_closed:true})).restaurants,[])
  const menu=await call('get_menu',r)
  const rows=menu.dishes as {id:string,allowed:boolean,blocked_reasons:{code:string}[]}[]
  assert.equal(rows.length,25)
  assert.ok(rows.every(d=>!d.allowed))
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
  assert.equal((await call('view_cart')).checkout_blocked,true)
  assert.ok((await commerce.addToCart(other,line)).ok)
})

test('a new allergy blocks challenge consumption and a revision bump invalidates approval',async()=>{
  const {call,repo}=world()
  await call('add_to_cart',{dish_id:'D0001',quantity:6})
  const {confirmation_id}=await call('preview_order')
  const result=await call('place_order',{confirmation_id},'RECONFIRMATION_REQUIRED')
  const {challenge_id}=(result.error as {challenge:{challenge_id:string}}).challenge
  repo.setProfile(peanut)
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
