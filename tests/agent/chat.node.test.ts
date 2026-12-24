import test from 'node:test'
import assert from 'node:assert/strict'
import {createChat} from '../../src/agent/chat.ts'
import type {Event} from '../../src/agent/contract.ts'
import {fixture,now,preview} from './fixture.ts'

const origin='http://127.0.0.1:3000'
function server(enabled=true) {
  const a=fixture(1), b=fixture(2)
  const chat=createChat({origin,model:enabled?a.model:null,now:()=>now,
    async session(req){
      const key=req.headers.get('fixture')
      if (key!=='a'&&key!=='b') return null
      const f=key==='a'?a:b
      return {key,expires:now+10000,profileVersion:f.stats.profile,
        async open(){return {...f.tools,async close(){}}}}
    }})
  const post=(message='',cursor='',key='a',site=origin,extra='')=>chat(new Request(origin+'/api/chat',{
    method:'POST',headers:{origin:site,fixture:key,'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({message,cursor}).toString()+extra}))
  return {a,b,post}
}
async function stream(response:Response) {
  assert.equal(response.status,200)
  assert.match(response.headers.get('content-type')!,/ndjson/)
  assert.match(response.headers.get('cache-control')!,/no-store/)
  const text=await response.text()
  assert.doesNotMatch(text,/hidden-confirm|hidden-challenge|FixtureSecret/)
  const rows:Event[]=text.trim().split('\n').map(s=>JSON.parse(s))
  const done=rows.at(-1)
  assert.ok(done?.type==='done'&&done.cursor)
  return {rows,...done}
}

test('no model allows an authenticated cart read only. Reject bad origins, identity and extra fields',async()=>{
  const {post,a}=server(false)
  assert.equal((await post('','','a','https://other.invalid')).status,403)
  assert.equal((await post('','','missing')).status,401)
  for (const extra of ['&message=yes','&confirmation_id=fake','&role=assistant','&tool=place_order'])
    assert.equal((await post('','','a',origin,extra)).status,400)
  assert.equal((await post('a'.repeat(1001))).status,400)
  const {rows,cursor,model}=await stream(await post())
  assert.equal(model,false)
  assert.ok(rows.some(r=>r.type==='cart'&&r.cart?.total===1000))
  assert.equal((await post('yes',cursor)).status,503)
  assert.equal(a.inputs.length,0)
})

test('a trace starts before the tool returns, transport failure disables the cursor',async()=>{
  const {post,a}=server()
  const call=a.tools.call
  let release!:()=>void
  const deferred=new Promise<void>(resolve=>{release=resolve})
  a.tools.call=async(name,args)=>{await deferred;return call(name,args)}
  const response=await post()
  const reader=response.body!.getReader()
  const first=await reader.read()
  assert.deepEqual(JSON.parse(new TextDecoder().decode(first.value)),{type:'trace',tool:'view_cart',status:'calling'})
  assert.equal((await post('yes')).status,409)
  release()
  await reader.cancel()
  assert.equal((await post('yes','')).status,409)
})

test('foreign and stale cursors cannot authorize a tool, concurrent yes submits at most once',async()=>{
  const {post,a,b}=server()
  const sync=await stream(await post())
  const other=await stream(await post('','','b'))
  assert.ok(other.rows.some(r=>r.type==='cart'&&r.cart?.total===2000))
  a.queue.push(preview)
  const offer=await stream(await post('checkout',sync.cursor))
  assert.ok(offer.rows.some(r=>r.type==='preview'))
  assert.equal((await post('yes',offer.cursor,'b')).status,409)
  assert.equal((await post('yes',sync.cursor)).status,409)
  const replies=await Promise.all([post('yes',offer.cursor),post('yes',offer.cursor)])
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409])
  const done=await stream(replies.find(r=>r.ok)!)
  assert.ok(done.rows.some(r=>r.type==='cart'&&r.cart?.total===0))
  assert.equal(a.stats.placed,1)
  assert.equal(b.stats.placed,0)
  assert.equal((await post('yes',offer.cursor)).status,409)
})

test('a profile revision or a read-only resync invalidates approval across tabs',async()=>{
  const {post,a}=server()
  const sync=await stream(await post())
  a.queue.push(preview)
  const offer=await stream(await post('checkout',sync.cursor))
  a.stats.profile++
  assert.equal((await post('yes',offer.cursor)).status,409)
  const fresh=await stream(await post())
  a.queue.push(preview)
  const next=await stream(await post('checkout',fresh.cursor))
  const refetch=await stream(await post())
  assert.equal((await post('yes',next.cursor)).status,409)
  await stream(await post('yes',refetch.cursor))
  assert.equal(a.stats.placed,0)
})

test('a dietary disclosure clears an existing preview and survives refresh only in its own session',async()=>{
  const {post,a,b}=server()
  const start=await stream(await post())
  a.queue.push(preview)
  const offer=await stream(await post('checkout',start.cursor))
  assert.ok(offer.rows.some(r=>r.type==='preview'))
  a.queue.push({tool:'view_cart'})
  const disclosure=await stream(await post('I cannot eat peanuts',offer.cursor))
  assert.ok(disclosure.rows.some(r=>r.type==='cart'&&r.cart?.blocked))
  assert.equal((await post('yes',offer.cursor)).status,409)
  await stream(await post('yes',disclosure.cursor))

  const refreshed=await stream(await post())
  const other=await stream(await post('','','b'))
  assert.ok(refreshed.rows.some(r=>r.type==='cart'&&r.cart?.restrictions.blockedItems.includes('D0001')))
  assert.ok(other.rows.some(r=>r.type==='cart'&&r.cart?.blocked===false&&r.cart.restrictions.chat.allergens.length===0))
  a.queue.push(preview)
  const retry=await stream(await post('checkout',refreshed.cursor))
  assert.ok(!retry.rows.some(r=>r.type==='preview'))
  await stream(await post('yes',retry.cursor))
  assert.equal(a.argsFor('preview_order').length,1) // only the offer before disclosure
  assert.equal(a.argsFor('place_order').length,0)
  assert.equal(a.stats.placed,0)
  assert.equal(a.cart.get('D0001'),1)
  assert.equal(b.cart.get('D0001'),2)
})

test('R31c · a plain dish request in one stream session searches directly and leaves other sessions untouched',async()=>{
  const {post,a}=server()
  const sync=await stream(await post())
  // R39: the opening sync also runs read-only starter-chip searches (veg_only, ₹300); the turn itself searches once.
  const starterSearches=a.argsFor('search_restaurants').length
  assert.ok(sync.rows.some(r=>r.type==='done'&&Array.isArray(r.starters)))
  const asked=await stream(await post('find me kottu',sync.cursor))
  assert.deepEqual(a.argsFor('search_restaurants').slice(starterSearches),[{query:'kottu'}])
  assert.ok(a.argsFor('search_restaurants').slice(0,starterSearches).every(s=>s.veg_only===true&&s.max_price===300))
  assert.ok(asked.rows.some(r=>r.type==='choices'&&r.choices.length>0))
  assert.ok(asked.rows.some(r=>r.type==='cart'&&r.cart?.blocked===false&&!r.cart.restrictions.chat.clarifyFood))
  const other=await stream(await post('','','b'))
  assert.ok(other.rows.some(r=>r.type==='cart'&&r.cart?.blocked===false&&!r.cart.restrictions.chat.clarifyFood))
  assert.equal((await post('food only',sync.cursor)).status,409,'a stale cursor cannot replay')
  assert.equal(a.inputs.length,0)
  for (const name of ['add_to_cart','preview_order','place_order'] as const) assert.deepEqual(a.argsFor(name),[])
})
