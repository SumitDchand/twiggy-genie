// Exercise the same handler and stream reader used by /genie with injected sessions only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createChat,type Session} from '../../src/agent/chat.ts'
import {readChat,presentation,type Availability} from '../../src/agent/availability.ts'
import {fixture,now} from './fixture.ts'

const origin='http://127.0.0.1:3000'
const sync=(site=origin)=>new Request(origin+'/api/chat',{method:'POST',
  headers:{origin:site,'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams({message:'',cursor:''})})
const consume=(r:Response)=>readChat(r,()=>{})
function gated(state:Availability){
  const view=presentation(state)
  assert.match(view.notice,/chat and checkout are (?:disabled|unavailable)/i)
  assert.doesNotMatch(view.detail,/find a dish|adjust portions|placing|before ordering/i)
  assert.ok(!state.ready?.model)
}
function session(f:ReturnType<typeof fixture>):Session {
  return {key:'same-session',expires:now+1000,profileVersion:1,async open(){
    return {...f.tools,async close(){}}
  }}
}

test('initial page and repeated sync with missing service configuration never promise ordering',async()=>{
  gated({kind:'checking',ready:null})
  for (const config of [{origin:undefined},{origin,accountConfigured:false}]) {
    let reads=0
    const handle=createChat({...config,model:null,async session(){reads++;return null}})
    for (let i=0;i<2;i++) {
      const r=await handle(sync())
      assert.equal(r.status,503)
      const state=await consume(r)
      assert.equal(state.kind,'service')
      assert.match(presentation(state).notice,/disabled.*no model/i)
      assert.doesNotMatch(JSON.stringify(presentation(state)),/interrupted|refresh/i)
      gated(state)
    }
    assert.equal(reads,0)
  }
})

test('differentiate account store failure, missing or expired session and wrong origin',async()=>{
  const f=fixture()
  const options={origin,model:null,now:()=>now}
  const broken=createChat({...options,async session(){throw Error('private detail')}})
  const failure=await consume(await broken(sync()))
  gated(failure)
  assert.equal(failure.kind,'service')
  assert.doesNotMatch(JSON.stringify(failure),/private detail/)
  for(const user of [null,{...session(f),expires:now}]){
    const handle=createChat({...options,async session(){return user}})
    const state=await consume(await handle(sync()))
    gated(state)
    assert.equal(state.kind,'signedOut')
    assert.match(presentation(state).title,/sign in/i)
    assert.equal((await consume(await handle(sync('https://unapproved.invalid')))).kind,'origin')
  }
  assert.equal(f.argsFor('view_cart').length,0)
})

test('successful cart sync advertises read-only, editing and checkout capabilities separately',async()=>{
  for (const [model,checkout] of [[false,false],[false,true],[true,false],[true,true]]){
    const f=fixture()
    f.tools.checkout=checkout
    const handle=createChat({origin,model:model?f.model:null,now:()=>now,async session(){return session(f)}})
    const calls:string[]=[]
    const state=await readChat(await handle(sync()),event=>{
      if (event.type==='trace'&&event.status==='calling') calls.push(event.tool)
    })
    assert.equal(state.kind,'ready')
    const view=presentation(state)
    if (!model) gated(state)
    else if (!checkout) {
      assert.match(view.notice,/checkout is disabled/i)
      assert.doesNotMatch(view.detail,/placing/i)
    } else assert.match(view.detail,/yes before placing/i)
    assert.deepEqual(calls,['view_cart'])
    assert.equal(f.inputs.length,0)
  }
})

test('failed cart connection or missing cart cannot enable messaging, healthy refresh recovers read-only',async()=>{
  const f=fixture()
  const call=f.tools.call
  let down=true
  const handle=createChat({origin,model:null,now:()=>now,async session(){
    if (down) return {...session(f),async open(){throw Error('no cart service')}}
    return session(f)
  }})
  const offline=await consume(await handle(sync()))
  assert.equal(offline.kind,'cart')
  gated(offline)
  down=false
  f.tools.call=async()=>({isError:true,data:{}})
  const refused=await consume(await handle(sync()))
  assert.equal(refused.kind,'cart')
  gated(refused)
  f.tools.call=call
  const recovered=await consume(await handle(sync()))
  assert.equal(recovered.kind,'ready')
  gated(recovered)
})

test('an interrupted stream, stale session or an error page grants no usable cursor',async()=>{
  const f=fixture()
  const handle=createChat({origin,model:f.model,now:()=>now,async session(){return session(f)}})
  const body=await (await handle(sync())).text()
  const partial=body.slice(0,body.lastIndexOf('{"type":"done"'))
  assert.ok(partial.length>0)
  for(const response of [new Response(partial),new Response(body+'{'),new Response('not json'),new Response(null),
      new Response(new ReadableStream({start(controller){controller.error(Error('network failure'))}}))]){
    const state=await consume(response)
    assert.equal(state.kind,'interrupted')
    assert.equal(state.ready,null)
    assert.match(presentation(state).detail,/no action was retried/i)
  }
  assert.equal((await consume(new Response(null,{status:409}))).kind,'stale')
  assert.equal((await consume(new Response('unknown error',{status:500}))).kind,'service')
  assert.equal((await consume(new Response(null,{status:400}))).kind,'rejected')
})

const frame=(...events:unknown[])=>events.map(e=>JSON.stringify(e)+'\n').join('')
const done={type:'done',model:true,checkout:false,useHistory:false,cursor:'synthetic'}
async function sample() {
  const f=fixture(1)
  const rows=await f.send('')
  const cart=rows.find(e=>e.type==='cart')?.cart
  assert.ok(cart)
  return {type:'cart' as const,cart}
}

test('A-R2 a null cart is terminal even before a valid cart and done',async()=>{
  const valid=await sample()
  const receipt={type:'text',text:'Synthetic result received.'}
  const missing={type:'cart',cart:null}
  for (const prefix of [[],[valid]]) {
    const seen:unknown[]=[]
    const result=await readChat(new Response(frame(...prefix,receipt,missing,valid,done)),e=>seen.push(e))
    assert.equal(result.kind,'cart')
    assert.equal(result.ready,null)
    assert.deepEqual(seen,[...prefix,receipt,missing])
  }
})

test('A-R2 reject unknown and malformed frames before forwarding, retain the earlier outcome',async()=>{
  const valid=await sample()
  const receipt={type:'text',text:'Synthetic receipt.'}
  const cart=valid.cart
  const {saved,chat}=cart.restrictions
  const choices={type:'choices',choices:[{id:'D0001',restaurant:'R001',name:'Rice',price:10,spice:1,veg:'veg',allergens:[],eta:20}]}
  const summary={items:cart.items,total:cart.total,address:'Fixture',eta:30,reasons:[],expires:new Date(now).toISOString()}
  const bad=[
    {type:'unknown'},{type:'user',text:'hello'},{type:'text',text:{}},
    {type:'trace',tool:'bad',status:'ok'},{type:'trace',tool:'view_cart',status:'bogus'},
    {type:'cart'},{type:'cart',cart:{}},{type:'cart',cart:{...cart,total:1}},
    {type:'cart',cart:{...cart,items:[{...cart.items[0],quantity:0}]}},
    {type:'cart',cart:{...cart,items:[{...cart.items[0],line_total:7}],total:7}},
    {type:'cart',cart:{...cart,restrictions:{saved,chat,blockedItems:[{}]}}},
    {type:'cart',cart:{...cart,restrictions:{...cart.restrictions,saved:{...saved,allergens:['unknown']}}}},
    {type:'cart',cart:{...cart,restrictions:{...cart.restrictions,chat:{...chat,diets:[null]}}}},
    {type:'choices'},{type:'choices',choices:[null]},{type:'choices',choices:[{...choices.choices[0],allergens:[2]}]},
    {type:'preview',again:false},{type:'preview',again:false,summary:{...summary,items:null}},
    {type:'preview',again:false,summary:{...summary,reasons:['not_a_reason']}},
    {type:'preview',again:false,summary:{...summary,expires:'unknown'}},
    {type:'preview',again:'yes',summary},
  ]
  for (const event of bad) {
    const seen:unknown[]=[]
    const result=await readChat(new Response(frame(valid,receipt,event,done)),e=>seen.push(e))
    assert.equal(result.kind,'interrupted',JSON.stringify(event))
    assert.deepEqual(seen,[valid,receipt])
  }
})

test('A-R2 multiple server snapshots, legitimate choices, previews and arbitrary byte boundaries work',async()=>{
  const valid=await sample()
  const f=fixture(1)
  const menu=await f.send('show menu',{tool:'get_menu',restaurant_id:'R001'})
  const offer=await f.send('checkout',{tool:'preview_order'})
  assert.ok(menu.some(e=>e.type==='choices'))
  assert.ok(offer.some(e=>e.type==='preview'))
  const events=[valid,...menu,...offer,{type:'text',text:'₹1,000'}]
  const bytes=new TextEncoder().encode(frame(...events,done))
  const response=new Response(new ReadableStream({start(controller){
    for (let i=0;i<bytes.length;i+=5) controller.enqueue(bytes.slice(i,i+5))
    controller.close()
  }}))
  const seen:unknown[]=[]
  assert.equal((await readChat(response,e=>seen.push(e))).kind,'ready')
  assert.deepEqual(seen,events)
})

test('A-R2 malformed completion, malformed UTF-8 and extra frames never grant a cursor',async()=>{
  const valid=await sample()
  for(const stream of [frame(valid,{...done,cursor:'  '}),frame(valid,done,done),frame(valid,done,valid),
    frame(valid,{...done,model:'true'}),frame(valid,done)+'{',frame(done)]) {
    assert.equal((await consume(new Response(stream))).kind,'interrupted')
  }
  const encoder=new TextEncoder()
  const bytes=new Uint8Array([...encoder.encode(frame(valid)+'{"type":"text","text":"'),255,
    ...encoder.encode('"}\n'+frame(done))])
  const seen:unknown[]=[]
  assert.equal((await readChat(new Response(bytes),e=>seen.push(e))).kind,'interrupted')
  assert.deepEqual(seen,[valid])
})

test('A-R2 bound unfinished frames, cancel bad input, preserve an earlier receipt in the same chunk',async()=>{
  const receipt={type:'text',text:'Synthetic outcome.'}
  const encoder=new TextEncoder()
  for (const tail of ['x'.repeat(128*1024+1),frame({type:'unknown'}),'{"broken":}\n']){
    const seen:unknown[]=[]
    let cancelled=false
    const res=new Response(new ReadableStream({
      start(c){c.enqueue(encoder.encode(frame(receipt)+tail))},
      cancel(){cancelled=true},
    }))
    assert.equal((await readChat(res,e=>seen.push(e))).kind,'interrupted')
    assert.deepEqual(seen,[receipt])
    assert.equal(cancelled,true)
  }
  const locked=new Response('held')
  const reader=locked.body!.getReader()
  try { assert.equal((await consume(locked)).kind,'interrupted') }
  finally { reader.releaseLock() }
})
