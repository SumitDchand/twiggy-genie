// R58: the host page's read-only cart refresh (refresh=cart) during a group order. It returns the current cart through
// the same tools and checks as a turn, never runs the model, claims no lease and saves nothing.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createChat} from '../../src/agent/chat.ts'
import type {Event} from '../../src/agent/contract.ts'
import {fixture,now,preview} from './fixture.ts'

const origin='http://127.0.0.1:3000'
function server() {
  const a=fixture(1)
  const chat=createChat({origin,model:a.model,now:()=>now,
    async session(req){
      if (req.headers.get('fixture')!=='a') return null
      return {key:'a',expires:now+10000,profileVersion:a.stats.profile,async open(){return {...a.tools,async close(){}}}}
    }})
  const send=(body:string,key='a',site=origin)=>chat(new Request(origin+'/api/chat',{method:'POST',
    headers:{origin:site,fixture:key,'content-type':'application/x-www-form-urlencoded'},body}))
  const post=(message='',cursor='')=>send(new URLSearchParams({message,cursor}).toString())
  return {a,send,post}
}
async function done(response:Response) {
  assert.equal(response.status,200)
  const rows:Event[]=(await response.text()).trim().split('\n').map(s=>JSON.parse(s))
  const last=rows.at(-1)
  assert.ok(last?.type==='done'&&last.cursor)
  return last
}

test('refresh=cart returns the cart as JSON without running the model, and only for a signed-in same-origin session',async()=>{
  const {a,send,post}=server()
  assert.equal((await send('refresh=cart')).status,409,'no conversation yet: the page loads normally first')
  await done(await post())
  const before=a.inputs.length
  const r=await send('refresh=cart')
  assert.equal(r.status,200)
  assert.match(r.headers.get('content-type')!,/application\/json/)
  assert.match(r.headers.get('cache-control')!,/no-store/)
  const body=await r.json() as {type:string,cart:{total:number,version:number}}
  assert.equal(body.type,'cart')
  assert.equal(body.cart.total,1000)
  assert.equal(a.inputs.length,before,'no model call')
  assert.equal((await send('refresh=cart','b')).status,401)
  assert.equal((await send('refresh=cart','a','https://other.invalid')).status,403)
  for (const extra of ['refresh=cart&message=yes','refresh=all','refresh=cart&cursor=x']) assert.equal((await send(extra)).status,400,extra)
})

test('refresh=cart saves nothing: an open review keeps its cursor and nothing is placed by the refresh',async()=>{
  const {a,send,post}=server()
  const sync=await done(await post())
  a.queue.push(preview)
  const offer=await done(await post('checkout',sync.cursor))
  for (let i=0;i<3;i++) assert.equal((await send('refresh=cart')).status,200)
  assert.equal(a.stats.placed,0)
  await done(await post('yes',offer.cursor))
  assert.equal(a.stats.placed,1,'the review the person saw is still the one they confirm')
})

test('refresh=cart refuses while the profile changed (the page must reload it)',async()=>{
  const {a,send,post}=server()
  await done(await post())
  a.stats.profile++
  assert.equal((await send('refresh=cart')).status,409)
})

test('a friend’s change seen through refresh=cart: new cursor, the next message is not stopped, an open review is dropped',async()=>{
  const {a,send,post}=server()
  const sync=await done(await post())
  a.queue.push(preview)
  const offer=await done(await post('checkout',sync.cursor))
  // A friend adds a dish to the host's cart (another session writes it).
  a.cart.set('D0002',1); a.stats.revision++
  const r=await send('refresh=cart')
  assert.equal(r.status,200)
  const body=await r.json() as {cart:{items:{dish_id:string}[]},cursor?:string}
  assert.ok(body.cart.items.some(i=>i.dish_id==='D0002'),'the page gets the new cart')
  assert.match(body.cursor??'',/^[0-9a-f-]{36}$/,'and a new cursor')
  assert.equal((await post('yes',offer.cursor)).status,409,'the old cursor (another tab, or the old review) no longer works')
  const yes=await post('yes',body.cursor)
  const text=(await yes.text())
  assert.equal(a.stats.placed,0,'the review was for the old cart: “yes” places nothing')
  assert.doesNotMatch(text,/changed elsewhere/,'the host saw this cart, so they are not told it changed elsewhere')
  // Unchanged since: no new cursor.
  const again=await (await send('refresh=cart')).json() as {cursor?:string}
  assert.equal(again.cursor,undefined)
})
