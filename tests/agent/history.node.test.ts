// G2/M5 boundary. Scripted session resolution and model, real chat handler and tool registry.
// No bearer issuance, SDK transport, provider, Next server or SQL.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {createChat,type Session} from '../../src/agent/chat.ts'
import type {Event,GenieModel} from '../../src/agent/contract.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {add,menu,now,preview} from './fixture.ts'

const ids=(events:Event[])=>events.flatMap(e=>e.type==='choices'?e.choices.map(c=>c.id):[])
const read=(file:string)=>JSON.parse(readFileSync(new URL('../../'+file,import.meta.url),'utf8'))
function world(){
  const origin='http://127.0.0.1:3000'
  const profile:UserContext=read('src/domain/examples/slice1.json').fixture_users.u_example
  const alice:UserContext={...profile,userId:'alice',diet:'nonveg',allergens:[],budget:2000}
  const bob:UserContext={...alice,userId:'bob',diet:'veg'}
  const repo=makeMemoryRepo({users:[alice,bob],restaurants:read('twiggy_genie_v1/restaurants.json'),
    dishes:read('twiggy_genie_v1/dishes.json')})
  let seq=0
  const registry=createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo,{now:()=>new Date(now)},()=>String(++seq))})
  const sessions=new WeakMap<Request,Session>()
  const model:GenieModel={async decide({message}){
    if (message==='show menu') return menu
    if (message.startsWith('add ')) return {...add,dish_id:message.slice(4)}
    if (message==='checkout') return preview
    return {tool:'view_cart'}
  }}
  const handler=createChat({origin,model,now:()=>now,session:async req=>sessions.get(req)??null})
  function chat(user:UserContext,key:string) {
    let cursor=''
    const tracked:string[]=[]
    function post(message:string,provided=cursor,extra=''){
      const req=new Request(origin+'/api/chat',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},
        body:new URLSearchParams({message,cursor:provided}).toString()+extra})
      sessions.set(req,{key,profileVersion:user.profileVersion,expires:now+60000,async open(){
        return {checkout:true,async close(){},async call(name,args){
          if(name==='track_order') tracked.push(String(args.order_id))
          const result=await registry.call(user,name,args)
          assert.ok(result)
          return {isError:result.isError,data:result.structuredContent}
        }}
      }})
      return handler(req)
    }
    async function send(message:string){
      const response=await post(message)
      assert.equal(response.status,200)
      const events:Event[]=(await response.text()).trim().split('\n').map(line=>JSON.parse(line))
      const done=events.at(-1)
      assert.ok(done?.type==='done')
      cursor=done.cursor
      return events
    }
    async function buy(dish:string){
      assert.ok(ids(await send('show menu')).includes(dish))
      await send('add '+dish)
      assert.ok((await send('checkout')).some(e=>e.type==='preview'))
      assert.ok((await send('yes')).some(e=>e.type==='text'&&e.text.includes('placed')))
    }
    return {post,send,buy,tracked,cursor:()=>cursor}
  }
  return {alice,bob,repo,registry,chat}
}

test('unknown and mixed chat holds survive sync without changing the profile or a second session',async()=>{
  for (const phrase of ['I am allergic to fish','I am allergic to peanuts and fish']) {
    const {alice,registry,chat}=world()
    const first=chat(alice,'first'),other=chat(alice,'other')
    await first.send('')
    await first.send(phrase)
    const refresh=await first.send('')
    assert.ok(refresh.some(e=>e.type==='text'&&e.text.includes('not automatically saved')))
    const direct=await registry.call(alice,'view_cart',{})
    assert.deepEqual(direct?.structuredContent.active_restrictions,{diet:'nonveg',allergens:[],unrecognized_allergens:[]})
    const clean=await other.send('')
    assert.ok(clean.some(e=>e.type==='cart'&&e.cart&&!e.cart.blocked&&!e.cart.restrictions.chat.unverified))
    assert.ok(ids(await other.send('show menu')).length)
    assert.deepEqual(ids(await first.send('show menu')),[])
  }
})

test('chat allergy is local to the conversation; a saved allergy also applies to direct MCP and fresh sessions (R46 tag rule)',async()=>{
  const {alice,repo,registry,chat}=world()
  const peanutTagged=(events:Event[])=>events.flatMap(e=>e.type==='choices'?e.choices.filter(c=>c.allergens.includes('peanut')).map(c=>c.id):[])
  const a=chat(alice,'allergy-chat')
  await a.send('')
  const notice=await a.send('I cannot eat peanuts')
  assert.ok(notice.some(e=>e.type==='text'&&e.text.includes('only in this conversation')))
  const shown=await a.send('show menu')
  assert.ok(ids(shown).length>0 && peanutTagged(shown).length===0)
  const fresh=chat(alice,'other-chat')
  await fresh.send('')
  assert.ok(ids(await fresh.send('show menu')).length)
  // Deliberately expose the gap. Direct tools only know the saved profile: D0010 lists peanut.
  assert.equal((await registry.call(alice,'add_to_cart',{dish_id:'D0010'}))?.isError,false)
  await a.send('')
  await a.send('checkout')
  await a.send('yes')
  assert.deepEqual(repo.counts(),{orders:0,confirmations:0,challenges:0},'the chat’s own peanut rule blocks the tagged line')
  repo.setProfile({...alice,allergens:['peanut'],profileVersion:2})
  assert.equal((await registry.call(alice,'preview_order',{}))?.isError,true)
  assert.equal((await registry.call(alice,'add_to_cart',{dish_id:'D0015'}))?.isError,true)
  await fresh.send('')
  assert.equal(peanutTagged(await fresh.send('show menu')).length,0)
  assert.equal((await registry.call(alice,'add_to_cart',{dish_id:'D0010',mode:'set',quantity:0,expected_version:1}))?.isError,false)
})

test('two sessions sharing one chat handler and store only recall their own confirmed dishes',async()=>{
  const {alice,bob,repo,registry,chat}=world()
  const a=chat(alice,'session-a'), b=chat(bob,'session-b')
  await Promise.all([a.send(''),b.send('')])
  await a.send('use order history')
  await b.send('use order history')
  for(let i=0;i<2;i++) await Promise.all([a.buy('D0002'),b.buy('D0003')])
  assert.equal(repo.counts().orders,4)
  assert.equal((await b.post('my usual',a.cursor())).status,409)
  assert.equal((await b.post('my usual',b.cursor(),'&user_id=alice')).status,400)
  assert.equal((await b.post('my usual',b.cursor(),'&recentOrders=1')).status,400)
  const [first,second]=await Promise.all([a.send('my usual'),b.send('my usual')])
  assert.deepEqual(ids(first),['D0002'])
  assert.deepEqual(ids(second),['D0003'])
  for (const [owner,other,history] of [[alice,bob,a.tracked],[bob,alice,b.tracked]] as const) {
    assert.equal(new Set(history).size,2)
    for (const order_id of history) {
      assert.equal((await repo.getOrder(order_id))?.userId,owner.userId)
      const denied=await registry.call(other,'track_order',{order_id})
      assert.equal(denied?.isError,true)
      assert.match(JSON.stringify(denied?.structuredContent),/NOT_FOUND/)
    }
  }
  const off=await a.send('stop using order history')
  assert.ok(off.some(e=>e.type==='done'&&!e.useHistory))
  assert.deepEqual(ids(await a.send('my usual')),[])
  assert.equal(a.tracked.length,2)
  assert.deepEqual(ids(await b.send('my usual')),['D0003'])
  // A new session for the same account starts without the old session's list of order IDs.
  const fresh=chat(alice,'session-a2')
  await fresh.send('')
  assert.deepEqual(ids(await fresh.send('my usual')),[])
  assert.deepEqual(fresh.tracked,[])
  assert.deepEqual((await repo.getCart(alice.userId)).lines,[])
  assert.deepEqual((await repo.getCart(bob.userId)).lines,[])
  assert.equal(repo.counts().orders,4)
})

test('order frequency cannot set or override an explicit chat diet, saved allergy or unsupported exclusion',async()=>{
  const {alice,bob,repo,chat}=world()
  const a=chat(alice,'session-a'), b=chat(bob,'session-b')
  await a.send('')
  await b.send('')
  await a.send('use order history')
  await b.send('use order history')
  for(let i=0;i<2;i++) {await a.buy('D0002');await b.buy('D0003')}
  const initial=await a.send('my usual')
  assert.deepEqual(ids(initial),['D0002'])
  const before=initial.find(e=>e.type==='cart')?.cart
  assert.deepEqual(before?.restrictions.chat.diets,[])
  assert.deepEqual(before?.restrictions.chat.allergens,[])
  await a.send('I dislike chicken')
  const disliked=await a.send('my usual')
  assert.deepEqual(ids(disliked),[])
  assert.deepEqual(disliked.find(e=>e.type==='cart')?.cart?.restrictions,before?.restrictions)
  await a.send('I like chicken')
  assert.deepEqual(ids(await a.send('my usual')),['D0002'])
  await a.send("I'm vegetarian")
  await a.send('I love chicken')
  assert.deepEqual(ids(await a.send('my usual')),[])
  await a.send('add D0002')
  assert.deepEqual(ids(await b.send('my usual')),['D0003'])
  bob.allergens=['gluten']
  bob.profileVersion++
  repo.setProfile(bob)
  assert.equal((await b.post('my usual')).status,409)
  await b.send('')
  const after=await b.send('my usual')
  assert.deepEqual(ids(after),[])
  assert.deepEqual(after.find(e=>e.type==='cart')?.cart?.restrictions.saved.allergens,['gluten'])
  await b.send('add D0003')
  await a.send('avoid sesame')
  const n=a.tracked.length
  assert.deepEqual(ids(await a.send('order my usual')),[])
  assert.equal(a.tracked.length,n)
  for(const u of [alice,bob]) assert.deepEqual((await repo.getCart(u.userId)).lines,[])
  assert.equal(repo.counts().orders,4)
})
