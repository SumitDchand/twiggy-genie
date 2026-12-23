// R32: tag-based ordering with a saved acknowledgement. Real domain, MCP registry and controller over the v1
// catalogue (in-memory repo, synthetic user, simulated orders). D0010 lists peanut; D0005 lists no allergen.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {newConversation,turn} from '../../src/agent/genie.ts'
import type {Event,GenieModel,Tools} from '../../src/agent/contract.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import {ACK_FIELD,isRestrictionLikeKey,normalizeProfileInput} from '../../src/domain/profile.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {createAccountHandler,type AccountStore,type Login} from '../../src/auth/accounts.ts'
import type {EvalSession} from '../../src/auth/eval.ts'
import type {Restaurant} from '../../src/domain/types.ts'

const read=(f:string)=>JSON.parse(readFileSync(new URL('../../'+f,import.meta.url),'utf8'))
const now=Date.parse('2026-12-23T10:00:00Z')
const unsafe=/\bsafe\b|allergen[- ]free|free (?:of|from)|guarantee|no peanut/i
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read dynamic tool JSON
type Data=Record<string,any>

function world(extra:Partial<UserContext>={}) {
  const base=read('src/domain/examples/slice1.json').fixture_users.u_example
  const user={...base,userId:'tag-user',budget:2000,...extra} as UserContext
  const repo=makeMemoryRepo({users:[user],restaurants:read('twiggy_genie_v1/restaurants.json'),dishes:read('twiggy_genie_v1/dishes.json')})
  let seq=0
  const registry=createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo,{now:()=>new Date(now)},()=>'00000000-0000-4000-8000-'+String(++seq).padStart(12,'0'))})
  const calls:string[]=[]
  const mcp=async (name:string,args:Record<string,unknown>={})=>{
    const r=await registry.call(user,name as never,args)
    return {isError:r!.isError,data:r!.structuredContent as Data}
  }
  const tools:Tools={checkout:true,async call(name,args){calls.push(name);return mcp(name,args)}}
  const model:GenieModel={async decide({message}){
    if (message.startsWith('show menu')) return {tool:'get_menu',restaurant_id:'R001'}
    if (message==='lemon rice') return {tool:'search_restaurants',args:{query:'lemon rice'}}
    if (message==='checkout') return {tool:'preview_order'}
    return {tool:'view_cart'}
  }}
  const state=newConversation()
  async function send(message:string){
    const events:Event[]=[]
    await turn(state,message,{model,tools,emit:e=>events.push(e),signal:AbortSignal.timeout(5000),now:()=>now,profileVersion:user.profileVersion})
    return {events,text:events.filter(e=>e.type==='text').map(e=>e.text).join(' '),
      choices:(events.filter(e=>e.type==='choices').at(-1) as Extract<Event,{type:'choices'}>|undefined)?.choices??[],
      cart:(events.filter(e=>e.type==='cart').at(-1) as Extract<Event,{type:'cart'}>|undefined)?.cart}
  }
  return {user,mcp,send,calls,state}
}

test('R32 · profile input: the acknowledgement needs a boolean and a recognised, non-empty allergen list', ()=>{
  const base={diet:'veg',city:'Bengaluru',budget:500}
  assert.equal(isRestrictionLikeKey(ACK_FIELD),false)
  const ok=normalizeProfileInput({...base,allergens:['peanut'],[ACK_FIELD]:true},{strict:true})
  assert.ok(ok.ok && ok.value.allergenTagsAcknowledged===true)
  for (const allergens of [[],['peanut','durian']]) {
    const r=normalizeProfileInput({...base,allergens,[ACK_FIELD]:true},{strict:true})
    assert.ok(r.ok && r.value.allergenTagsAcknowledged===undefined, JSON.stringify(allergens))
  }
  const bad=normalizeProfileInput({...base,allergens:['peanut'],[ACK_FIELD]:'yes'},{strict:true})
  assert.deepEqual(bad,{ok:false,error:{field:ACK_FIELD,reason:'INVALID'}})
  const off=normalizeProfileInput({...base,allergens:['peanut']},{strict:true})
  assert.ok(off.ok && off.value.allergenTagsAcknowledged===undefined)
})

test('R32 · server: without the acknowledgement an allergy still pauses search, menu and cart (PD-27 default)', async()=>{
  const w=world()
  const search=await w.mcp('search_restaurants',{query:'dosa'})
  assert.equal(search.data.reason,'UNSUPPORTED_ALLERGEN')
  assert.equal('allergen_tags_acknowledged' in search.data.active_restrictions,false)
  const menu=await w.mcp('get_menu',{restaurant_id:'R001'})
  assert.ok(menu.data.dishes.every((d:Data)=>d.allowed===false))
  const add=await w.mcp('add_to_cart',{dish_id:'D0005',quantity:1})
  assert.ok(add.isError)
})

test('R32 · server: with the acknowledgement only dishes whose tags list none of the allergens are allowed', async()=>{
  const w=world({allergenTagsAcknowledged:true})
  const menu=await w.mcp('get_menu',{restaurant_id:'R001'})
  assert.equal(menu.data.active_restrictions.allergen_tags_acknowledged,true)
  const byId=new Map(menu.data.dishes.map((d:Data)=>[d.id,d]))
  assert.equal((byId.get('D0005') as Data).allowed,true)
  assert.equal((byId.get('D0010') as Data).allowed,false)
  assert.equal((byId.get('D0010') as Data).blocked_reasons[0].code,'ALLERGEN_CONFLICT')
  const search=await w.mcp('search_restaurants',{query:'lemon rice'})
  for (const r of search.data.restaurants??[]) for (const d of r.top_dishes) assert.ok(!d.allergens.includes('peanut'),d.id)
  const refused=await w.mcp('add_to_cart',{dish_id:'D0010',quantity:1})
  assert.ok(refused.isError)
  assert.equal(refused.data.error.code,'ALLERGEN_CONFLICT')
  const added=await w.mcp('add_to_cart',{dish_id:'D0005',quantity:1})
  assert.ok(!added.isError)
  assert.equal(added.data.checkout_blocked,false)
})

test('R32 · server: unrecognised labels keep ordering paused even with the flag set', async()=>{
  const w=world({unrecognizedAllergens:['durian'],allergenTagsAcknowledged:true})
  const menu=await w.mcp('get_menu',{restaurant_id:'R001'})
  assert.equal('allergen_tags_acknowledged' in menu.data.active_restrictions,false)
  assert.ok(menu.data.dishes.every((d:Data)=>d.allowed===false))
  assert.ok((await w.mcp('add_to_cart',{dish_id:'D0005',quantity:1})).isError)
})

test('R32 · chat: acknowledged user browses, adds, previews and places; every dish reply restates the tag limit', async()=>{
  const w=world({allergenTagsAcknowledged:true})
  const menu=await w.send('show menu')
  assert.ok(menu.choices.length>0)
  assert.ok(menu.choices.every(c=>!c.allergens.includes('peanut')),'no peanut-tagged choice')
  assert.match(menu.text,/left out dishes whose menu tags list peanut.*incomplete.*cross-contact/i)
  assert.equal(menu.cart?.restrictions.saved.acknowledged,true)
  const add=await w.send('add 1 D0005')
  assert.deepEqual(add.cart?.items.map(i=>i.dish_id),['D0005'])
  assert.equal(add.cart?.blocked,false)
  const review=await w.send('checkout')
  assert.ok(review.events.some(e=>e.type==='preview'))
  assert.match(review.text,/None of these dishes’ menu tags list peanut, but tags can be incomplete and don’t cover kitchen cross-contact/)
  const placed=await w.send('yes')
  assert.ok(placed.events.some(e=>e.type==='order'),placed.text)
  for (const t of [menu.text,add.text,review.text,placed.text]) assert.doesNotMatch(t,unsafe)
})

test('R32 · chat: an unacknowledged allergy pauses and explains how to turn on tag-based ordering', async()=>{
  const w=world()
  const r=await w.send('show menu')
  assert.match(r.text,/paused recommendations and ordering/)
  assert.match(r.text,/tick “Order using menu allergen tags” in your delivery profile/)
  assert.equal(r.choices.length,0)
  assert.ok(!w.calls.includes('get_menu'))
})

test('R32 · chat: an allergy stated only in chat still pauses an acknowledged user (it is not saved or acknowledged)', async()=>{
  const w=world({allergenTagsAcknowledged:true})
  const r=await w.send('I am allergic to soy')
  assert.match(r.text,/paused/)
  const next=await w.send('show menu')
  assert.equal(next.choices.length,0)
  assert.doesNotMatch(next.text,/tick “Order using menu allergen tags”/)
})

test('R32 · account form: allergenAck=yes saves the acknowledgement; omitting it clears it; other values are refused', async()=>{
  const origin='http://127.0.0.1:3000'
  const accounts=new Map<string,Login>(), users=new Map<string,UserContext>(), sessions=new Map<string,EvalSession>()
  const store:AccountStore={
    async create(login,user,s){accounts.set(login.username,login);users.set(user.userId,user);sessions.set(s.digest,s);return true},
    async find(name){return accounts.get(name)??null}, async start(s){sessions.set(s.digest,s)},
    async current(d){const s=sessions.get(d);return s?{profile:users.get(s.userId)!,expiresAt:s.expiresAt}:null},
    async update(d,user,v){if (sessions.get(d)?.userId!==user.userId||users.get(user.userId)?.profileVersion!==v) return false;users.set(user.userId,user);return true},
    async revoke(d){sessions.delete(d)},
  }
  const catalog={async listRestaurants(){return Array.from({length:20},(_,i)=>({id:'R'+i,city:'Bengaluru',lat:12,lng:77} as Restaurant))}}
  const handler=createAccountHandler(store,catalog,{now:()=>new Date(0)},origin)
  const post=(fields:Record<string,string>,cookie='')=>handler(new Request(origin+'/api/auth',{method:'POST',headers:{origin,cookie},body:new URLSearchParams(fields)}))
  const profile={address:'1 Synthetic Road',city:'Bengaluru',diet:'veg',budget:'500',allergens:'peanuts'}
  const created=await post({action:'signup',username:'tag_user',password:'synthetic passphrase for tests',...profile,allergenAck:'yes'})
  assert.equal(created.status,201)
  const cookie=created.headers.get('set-cookie')!.split(';')[0]
  const body=await created.json()
  assert.equal(body.profile.allergenAck,true)
  assert.equal([...users.values()][0].allergenTagsAcknowledged,true)
  const cleared=await post({action:'update',...profile,editKey:body.editKey},cookie)
  assert.equal(cleared.status,200)
  const after=await cleared.json()
  assert.equal(after.profile.allergenAck,false)
  assert.equal([...users.values()][0].allergenTagsAcknowledged,undefined)
  assert.equal((await post({action:'update',...profile,allergenAck:'on',editKey:after.editKey},cookie)).status,400)
  assert.equal((await post({action:'update',...profile,allergenAck:'yes',extra:'x',editKey:after.editKey},cookie)).status,400)
})

test('R32 · chat: restating a saved, acknowledged allergy (“without peanuts”) is covered, not a pause; a new one still pauses', async()=>{
  const w=world({allergenTagsAcknowledged:true})
  const r=await w.send('show menu without peanuts')
  assert.ok(r.choices.length>0 && r.choices.every(c=>!c.allergens.includes('peanut')), r.text)
  assert.deepEqual([...w.state.limits.allergens],[])
  assert.deepEqual(w.state.limits.covered,['peanut'])
  const soy=await w.send('show menu without soy')
  assert.equal(soy.choices.length,0)
  assert.match(soy.text,/paused/)
})

test('R32 · coverAllergens never drops an allergen: it moves back when the saved list stops covering it', async()=>{
  const {coverAllergens,limits}=await import('../../src/agent/safety.ts')
  const l=limits(); l.allergens.add('peanut'); l.allergens.add('soy')
  coverAllergens(l,{allergens:['peanut'],acknowledged:true})
  assert.deepEqual([...l.allergens],['soy']); assert.deepEqual(l.covered,['peanut'])
  coverAllergens(l,{allergens:['peanut'],acknowledged:false}) // acknowledgement withdrawn
  assert.deepEqual([...l.allergens].sort(),['peanut','soy']); assert.equal(l.covered,undefined)
  coverAllergens(l,{allergens:['peanut'],acknowledged:true})
  coverAllergens(l,{allergens:[],acknowledged:true}) // allergy removed from the profile
  assert.deepEqual([...l.allergens].sort(),['peanut','soy'])
})

test('R32 · chat: a dish whose every version lists the allergen is explained as such, not as missing', async()=>{
  const w=world({allergenTagsAcknowledged:true})
  const r=await w.send('lemon rice')
  assert.match(r.text,/“lemon rice” isn’t on any open menu near you that fits your diet and allergen tags, so I can’t order it\./)
  assert.ok(r.choices.every(c=>!c.allergens.includes('peanut')))
  assert.doesNotMatch(r.text,unsafe)
})
