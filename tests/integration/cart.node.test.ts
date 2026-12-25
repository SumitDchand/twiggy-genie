import assert from 'node:assert/strict'
import { test } from 'node:test'
import { offline } from './offline.ts'
import { createAccountHandler } from '../../src/auth/accounts.ts'
import type { DomainResult } from '../../src/domain/types.ts'

function value<T>(result: DomainResult<T>) {
  assert.ok(result.ok, result.ok ? '' : result.error.code)
  return result.value
}
function blocked<T>(result: DomainResult<T>, code: string) {
  assert.ok(!result.ok)
  assert.equal(result.error.code,code)
}
const base = {city:'Bengaluru', diet:'veg', allergens:[], budget:500}
const dosa = {dish_id:'D0001'}

test('A web profile revision reaches the bearer resolver and blocks an already-open cart',async()=>{
  const {auth,store,repo,time,profiles,service}=offline()
  const origin='https://shop.invalid'
  const clock={now:()=>new Date(time.ms)}
  // Use the same fixture session and profile maps for web and commerce.
  const handle=createAccountHandler({
    async create(_login,user,session) {await store.create(user,session);return true},
    async find() {throw Error('Unexpected login')},
    async start() {throw Error('Unexpected session')},
    current:hash=>store.lookup(hash,clock.now()),
    async update(hash,user,expected) {
      const current=await store.lookup(hash,clock.now())
      if (current?.profile.userId!==user.userId || current.profile.profileVersion!==expected) return false
      profiles.set(user.userId,user)
      repo.setProfile(user)
      return true
    },
    revoke:store.revoke,
  },repo,clock,origin)
  const post=(fields:Record<string,string>,cookie='')=>handle(new Request(origin+'/api/auth',{
    method:'POST',headers:{origin,cookie},body:new URLSearchParams(fields),
  }))
  const profile={address:'Test Lane',city:'Bengaluru',allergens:'',diet:'veg',budget:'500'}
  const response=await post({...profile,action:'signup',username:'cart_fixture',password:'synthetic form input only'})
  assert.equal(response.status,201)
  const cookie=response.headers.get('set-cookie')!.split(';')[0]
  const resolve=()=>auth.resolveBearer(cookie.split('=')[1])
  const before=await resolve()
  assert.ok(before)
  assert.equal(value(await service.addToCart(before,dosa)).total,343)
  const {editKey}=await response.json()
  const changed=await post({...profile,action:'update',editKey,allergens:'sesame',address:'New Lane'},cookie)
  assert.equal(changed.status,200)
  blocked(await service.addToCart(before,dosa),'UNSUPPORTED_ALLERGEN')
  const after=await resolve()
  assert.ok(after)
  const view=value(await service.viewCart(after))
  assert.equal(view.version,1)
  assert.ok(view.checkout_blocked && !view.items[0].allowed)
  assert.deepEqual(view.delivery_address,{label:'New Lane',source:'city_centroid'})
  assert.equal(value(await service.addToCart(after,{...dosa,mode:'set',expected_version:view.version,quantity:0})).total,0)
  assert.equal((await post({action:'logout'},cookie)).status,200)
  assert.equal(await resolve(),null)
})

test('A-2/4/5 real v1 data through token handler → search → menu → edit → remove, isolated', async () => {
  const {auth, issue, service, repo} = offline()
  async function customer() {
    const user = await auth.resolveBearer((await (await issue(base)).json()).token)
    assert.ok(user)
    return user
  }
  const [a,b] = await Promise.all([customer(),customer()])
  const hits = value(await service.searchRestaurants(a,{query:'Chaat Hub 1',max_price:343, max_eta_minutes:45}))
  assert.ok(hits.restaurants.some(r=>r.id==='R001'))
  const menu = value(await service.getMenu(a,{restaurant_id:'R001'}))
  assert.equal(menu.dishes.length,25)
  assert.equal(menu.dishes.filter(d=>d.allowed).length,22)
  const first = value(await service.addToCart(a,dosa))
  assert.deepEqual([first.total,first.version,first.eta_minutes],[343,1,45])
  for (const [dish_id,code] of [['D0002','DIET_CONFLICT'],['D0613','DIFFERENT_RESTAURANT']]) {
    blocked(await service.addToCart(a,{dish_id}),code)
  }
  blocked(await service.addToCart(a,{...dosa,user_id:b.userId,price:0}),'VALIDATION')
  assert.deepEqual(value(await service.viewCart(a)),first)
  assert.deepEqual((await repo.getCart(a.userId)).lines,[{dishId:'D0001',quantity:1}])
  const edit = value(await service.addToCart(a,{...dosa,mode:'set',expected_version:first.version,quantity:2}))
  assert.deepEqual([edit.total,edit.over_budget,edit.version],[686,true,2])
  assert.equal(value(await service.viewCart(b)).total,0)
  const empty = value(await service.addToCart(a,{...dosa,mode:'set',expected_version:edit.version,quantity:0}))
  assert.deepEqual([empty.total,empty.version,empty.items],[0,3,[]])
})

test('N-5/N-7 unsupported labels and unserved city cannot create a line or recommendations', async () => {
  const {auth, issue, service, repo} = offline()
  // R46 (D-17): a recognised allergy (['peanut']) follows the menu-tag rule; see the next test.
  for (const profile of [{allergens:['sesame']},{allergens:['peanut','nuts']},{city:'Kolkata'}]) {
    const user = await auth.resolveBearer((await (await issue({...base,...profile})).json()).token)
    assert.ok(user)
    const hits = value(await service.searchRestaurants(user,{}))
    assert.equal(hits.reason,profile.city ? 'CITY_NOT_SERVED' : 'UNSUPPORTED_ALLERGEN')
    assert.deepEqual(hits.restaurants,[])
    const menu = value(await service.getMenu(user,{restaurant_id:'R001'}))
    assert.ok(menu.dishes.every(d=>!d.allowed))
    blocked(await service.addToCart(user,dosa),profile.city ? 'OUT_OF_SERVICE_AREA' : 'UNSUPPORTED_ALLERGEN')
    assert.equal((await repo.getCart(user.userId)).version,0)
  }
})

test('R46 a recognised allergy blocks only dishes whose tags list it, and every result carries the tag note', async () => {
  const {auth, issue, service} = offline()
  const user = await auth.resolveBearer((await (await issue({...base,allergens:['peanut']})).json()).token)
  assert.ok(user)
  const hits = value(await service.searchRestaurants(user,{}))
  assert.ok(hits.restaurants.length > 0 && hits.reason === undefined)
  assert.ok(hits.restaurants.every(r=>r.top_dishes.every(d=>!d.allergens.includes('peanut'))))
  assert.match(hits.active_restrictions.allergen_note ?? '', /can't confirm every ingredient/)
  const menu = value(await service.getMenu(user,{restaurant_id:'R001'}))
  assert.ok(menu.dishes.filter(d=>d.allergens.includes('peanut')).every(d=>!d.allowed))
  assert.ok(menu.dishes.some(d=>d.allowed))
})

test('I-2/I-3 concurrent additions survive, then restrictions block stale writes and allow removal', async () => {
  const {issue,auth,profiles,repo,service} = offline()
  const token = (await (await issue(base)).json()).token
  const a = await auth.resolveBearer(token)
  assert.ok(a)
  const writes = await Promise.all([service.addToCart(a,dosa),service.addToCart(a,dosa)])
  assert.deepEqual(writes.map(w=>value(w).total).sort((x,y)=>x-y),[343,686])
  const revised = {...a,unrecognizedAllergens:['sesame'],profileVersion:2}
  profiles.set(a.userId,revised)
  repo.setProfile(revised)
  blocked(await service.addToCart(a,dosa),'UNSUPPORTED_ALLERGEN')
  const current = await auth.resolveBearer(token)
  assert.ok(current)
  const view = value(await service.viewCart(current))
  assert.ok(view.checkout_blocked && !view.items[0]?.allowed)
  assert.equal(value(await service.addToCart(current,{...dosa,mode:'set',expected_version:view.version,quantity:0})).total,0)
})
