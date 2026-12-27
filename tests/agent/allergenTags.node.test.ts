// R32: tag-based ordering with a saved acknowledgement. Real domain, MCP registry and controller over the v1
// catalogue (in-memory repo, synthetic user, simulated orders). D0010 lists peanut; D0005 lists no allergen.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {newConversation,tagCaution,turn} from '../../src/agent/genie.ts'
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

function world(extra:Partial<UserContext>={},rename:Record<string,string>={}) {
  const base=read('src/domain/examples/slice1.json').fixture_users.u_example
  const user={...base,userId:'tag-user',budget:2000,...extra} as UserContext
  const dishes=(read('twiggy_genie_v1/dishes.json') as {id:string,name:string}[]).map(d=>rename[d.id]?{...d,name:rename[d.id]}:d)
  const repo=makeMemoryRepo({users:[user],restaurants:read('twiggy_genie_v1/restaurants.json'),dishes:dishes as never})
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
    if (message==='lemon rice'||message==='vada'||message==='paneer vada') return {tool:'search_restaurants',args:{query:message}}
    if (message==='checkout') return {tool:'preview_order'}
    return {tool:'view_cart'}
  }}
  const state=newConversation()
  async function send(message:string){
    const events:Event[]=[]
    await turn(state,message,{model,tools,emit:e=>events.push(e),signal:AbortSignal.timeout(5000),now:()=>now,profileVersion:user.profileVersion})
    return {events,text:events.filter(e=>e.type==='text').map(e=>e.text).join(' '),
      note:events.flatMap(e=>e.type==='text'&&e.note?[e.note]:[]).join(' '),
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

test('R46 · server: without saved consent a recognised allergy blocks only tagged dishes; every result carries the tag note', async()=>{
  const w=world()
  const search=await w.mcp('search_restaurants',{query:'dosa'})
  assert.equal(search.data.reason,undefined)
  assert.ok(search.data.restaurants.length>0)
  for (const r of search.data.restaurants) for (const d of r.top_dishes) assert.ok(!d.allergens.includes('peanut'),d.id)
  assert.equal('allergen_tags_acknowledged' in search.data.active_restrictions,false)
  assert.match(search.data.active_restrictions.allergen_note,/menu tags list peanut are blocked\. Tags can't confirm every ingredient or kitchen cross-contact/)
  const menu=await w.mcp('get_menu',{restaurant_id:'R001'})
  const byId=new Map(menu.data.dishes.map((d:Data)=>[d.id,d]))
  assert.equal((byId.get('D0005') as Data).allowed,true)
  assert.equal((byId.get('D0010') as Data).blocked_reasons[0].code,'ALLERGEN_CONFLICT')
  assert.equal((await w.mcp('add_to_cart',{dish_id:'D0010',quantity:1})).data.error.code,'ALLERGEN_CONFLICT')
  const add=await w.mcp('add_to_cart',{dish_id:'D0005',quantity:1})
  assert.ok(!add.isError)
  assert.doesNotMatch(JSON.stringify([search.data,menu.data,add.data]),unsafe)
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
  // R61 (D-37): the answer stays short; the tag caution is the reply's note, drawn on its own line.
  assert.match(menu.text,/^I found \d+ vegetarian dishes\.$/)
  assert.equal(menu.note,tagCaution(['peanut']))
  assert.match(menu.note,/^None of these dishes list peanut on the menu\. Menus can be incomplete, and a dish may contain traces from the kitchen, so please check with the restaurant before ordering\.$/)
  assert.equal(menu.cart?.restrictions.saved.acknowledged,true)
  const add=await w.send('add 1 D0005')
  assert.deepEqual(add.cart?.items.map(i=>i.dish_id),['D0005'])
  assert.equal(add.cart?.blocked,false)
  const review=await w.send('checkout')
  assert.ok(review.events.some(e=>e.type==='preview'))
  assert.equal(review.note,tagCaution(['peanut']))
  assert.doesNotMatch(review.text,/None of these|menu tags/)
  const placed=await w.send('yes')
  assert.ok(placed.events.some(e=>e.type==='order'),placed.text)
  for (const t of [menu.text,menu.note,add.text,review.text,review.note,placed.text]) assert.doesNotMatch(t,unsafe)
})

const consentQuestion=/^You have a peanut allergy saved\. Idli Sambar’s menu tags don’t list peanut, but tags can’t confirm every ingredient or kitchen cross-contact\. Still add it\? Reply yes or no\.$/

test('R46 · chat: without saved consent Genie asks once per chat before the first add, and adds only after yes', async()=>{
  const w=world()
  const menu=await w.send('show menu')
  assert.ok(menu.choices.length>0 && menu.choices.every(c=>!c.allergens.includes('peanut')))
  assert.equal(menu.note,tagCaution(['peanut']))
  const ask=await w.send('add 1 D0005')
  assert.match(ask.text,consentQuestion)
  assert.ok(!w.calls.includes('add_to_cart'),'nothing is written before the yes')
  assert.deepEqual(ask.cart?.items,[])
  assert.equal(w.state.pending?.kind,'allergen')
  assert.deepEqual(w.state.next,['Yes','No'])
  const yes=await w.send('yes')
  assert.deepEqual(yes.cart?.items.map(i=>[i.dish_id,i.quantity]),[['D0005',1]])
  assert.match(yes.text,/^Added 1 × Idli Sambar/)
  // Once per chat: the next untagged dish is added straight away.
  await w.send('show menu')
  const second=await w.send('add 1 D0001')
  assert.deepEqual(second.cart?.items.map(i=>i.dish_id).sort(),['D0001','D0005'])
  assert.doesNotMatch(second.text,/Still add it/)
  for (const t of [menu.text,ask.text,yes.text,second.text]) assert.doesNotMatch(t,unsafe)
  // A new chat asks again.
  await w.send('start new chat')
  await w.send('show menu')
  assert.match((await w.send('add 1 D0005')).text,/Still add it\? Reply yes or no\.$/)
})

test('R46 · chat: “no”, or any other reply, to the allergen question adds nothing', async()=>{
  const w=world()
  await w.send('show menu')
  await w.send('add 1 D0005')
  const no=await w.send('no')
  assert.equal(no.text,'Okay, I didn’t add it. Would you like something else?')
  assert.ok(!w.calls.includes('add_to_cart'))
  await w.send('show menu')
  await w.send('add 1 D0005')
  const other=await w.send('show menu')
  assert.match(other.text,/^I didn’t add that dish\./)
  assert.ok(!w.calls.includes('add_to_cart'))
  // A stale yes (the question was withdrawn) does nothing either.
  const late=await w.send('yes')
  assert.ok(!w.calls.includes('add_to_cart'),late.text)
})

test('R46 · chat: saved consent (“don’t ask me in each chat”) skips the question; a dish whose name suggests the allergen still asks', async()=>{
  const w=world({allergens:['dairy'],allergenTagsAcknowledged:true},{D0006:'Paneer Vada'})
  // Search lists a hinted dish after the others (it drops out of a restaurant's top three when there are more).
  const vada=await w.send('vada')
  assert.ok(vada.choices.length>0 && !vada.choices.some(c=>c.id==='D0006'))
  const plain=await w.send('add 1 D0007')
  assert.deepEqual(plain.cart?.items.map(i=>i.dish_id),['D0007'])
  const menu=await w.send('paneer vada')
  assert.deepEqual(menu.choices.map(c=>[c.id,c.hint]),[['D0006','Name suggests milk']])
  const hinted=await w.send('add 1 D0006')
  assert.match(hinted.text,/Paneer Vada’s menu tags don’t list dairy, but tags can’t confirm every ingredient or kitchen cross-contact\. Its name suggests milk, so check with the restaurant first\. Still add it\? Reply yes or no\.$/)
  assert.deepEqual(hinted.cart?.items.map(i=>i.dish_id),['D0007'])
  const yes=await w.send('yes')
  assert.deepEqual(yes.cart?.items.map(i=>i.dish_id).sort(),['D0006','D0007'])
})

test('R46 · chat: an allergy stated only in this chat follows the tag rule here and still asks once, even with saved consent', async()=>{
  const w=world({allergenTagsAcknowledged:true})
  await w.send('I am allergic to soy')
  assert.deepEqual(w.state.limits.covered,['soy'])
  const menu=await w.send('show menu')
  assert.ok(menu.choices.length>0 && menu.choices.every(c=>!c.allergens.includes('soy')&&!c.allergens.includes('peanut')))
  assert.match(menu.note,/^None of these dishes list soy or peanut on the menu\./)
  const ask=await w.send('add 1 D0005')
  assert.match(ask.text,/^You have a peanut allergy saved and you asked to avoid soy in this chat\. Idli Sambar’s menu tags don’t list soy, peanut/)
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

test('R46 · chat: restating a saved allergy (“without peanuts”) or adding one (“without soy”) narrows the menu, not a pause', async()=>{
  const w=world({allergenTagsAcknowledged:true})
  const r=await w.send('show menu without peanuts')
  assert.ok(r.choices.length>0 && r.choices.every(c=>!c.allergens.includes('peanut')), r.text)
  assert.deepEqual([...w.state.limits.allergens],[])
  assert.deepEqual(w.state.limits.covered,['peanut'])
  const soy=await w.send('show menu without soy')
  assert.ok(soy.choices.length>0 && soy.choices.every(c=>!c.allergens.includes('soy')&&!c.allergens.includes('peanut')), soy.text)
  assert.deepEqual(w.state.limits.covered,['soy','peanut'])
})

test('R46 · coverAllergens never drops an allergen: an unrecognised saved label moves them back to the pausing set', async()=>{
  const {coverAllergens,limits}=await import('../../src/agent/safety.ts')
  const l=limits(); l.allergens.add('soy'); l.allergens.add('peanut')
  coverAllergens(l,{unknown:false})
  assert.deepEqual([...l.allergens],[]); assert.deepEqual(l.covered,['soy','peanut'])
  coverAllergens(l,{unknown:true}) // the profile now lists a label the tags can't check
  assert.deepEqual([...l.allergens].sort(),['peanut','soy']); assert.equal(l.covered,undefined)
  coverAllergens(l,{unknown:false})
  assert.deepEqual(l.covered,['soy','peanut'])
})

test('R32 · chat: a dish whose every version lists the allergen is explained as such, not as missing', async()=>{
  const w=world({allergenTagsAcknowledged:true})
  const r=await w.send('lemon rice')
  assert.match(r.text,/“lemon rice” isn’t on any open menu near you that fits your diet and allergen tags, so I can’t order it\./)
  assert.ok(r.choices.every(c=>!c.allergens.includes('peanut')))
  assert.doesNotMatch(r.text,unsafe)
})
