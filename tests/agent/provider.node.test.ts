// Offline only. Inject synthetic inputs and a transport that never leaves the process.
import assert from 'node:assert/strict'
import test from 'node:test'
import {configureProvider} from '../../src/agent/provider.server.ts'
import type {ModelInput} from '../../src/agent/contract.ts'
import {turn} from '../../src/agent/genie.ts'
import {fixture,now} from './fixture.ts'

const settings={enabled:true,provider:'gemini',model:'gemini-fixture'}
const marker='fixture-only'
const signal=new AbortController().signal
const input:ModelInput={message:'show menu',history:[],cart:[],choices:[]}
const response=(name:string,args:object={})=>Response.json({candidates:[{
  finishReason:'STOP',content:{role:'model',parts:[{functionCall:{name,args}}]},
}]})
const setup=(send:typeof globalThis.fetch,timeoutMs?:number)=>{
  const result=configureProvider({...settings,timeoutMs},()=>({apiKey:marker,fetch:send}))
  assert.equal(result.status,'configured')
  return result.model
}

test('off by default even with a supplier or model present, no implicit provider',()=>{
  let reads=0
  function unexpected():never {reads++;throw Error()}
  for (const config of [undefined,null,{}, {provider:'gemini',model:'gemini-fixture'},
    {...settings,enabled:false},Object.create(settings)]) {
    assert.deepEqual(configureProvider(config,unexpected),{status:'disabled',model:null})
  }
  for (const provider of ['other','Gemini',' gemini','https://example.invalid']) {
    assert.deepEqual(configureProvider({...settings,provider},unexpected),{status:'unsupported',model:null})
  }
  assert.equal(reads,0)
})

test('ambiguous switches, missing names, paths, extras and bad timeouts fail before private inputs',()=>{
  let reads=0
  function unexpected():never {reads++;throw Error()}
  for (const config of ['gemini',[],true,{enabled:true},{enabled:true,provider:'gemini'},
    Object.assign(Object.create(settings),{enabled:true}),
    {...settings,enabled:1},{...settings,enabled:'true'},{...settings,provider:''},
    {...settings,model:'other-test'},{...settings,model:'gemini-fixture?extra'},
    {...settings,baseURL:'https://example.invalid'},{...settings,apiKey:marker},
    {...settings,get provider(){return unexpected()}},
    {...settings,get enabled(){return unexpected()}},
    ...[null,0,1.5,15001,Infinity,NaN,'8000'].map(timeoutMs=>({...settings,timeoutMs}))]) {
    assert.deepEqual(configureProvider(config,unexpected),{status:'invalid',model:null})
  }
  assert.equal(reads,0)
})

test('missing or failing dependencies produce only a fixed local result',()=>{
  let attempts=0
  const send=async()=>{attempts++;return response('view_cart')}
  const invalid={status:'invalid',model:null}
  assert.deepEqual(configureProvider(settings),invalid)
  assert.deepEqual(configureProvider(settings,()=>{throw Error(marker+' synthetic user text')}),invalid)
  for (const apiKey of ['','bad value','x'.repeat(257)]) {
    assert.deepEqual(configureProvider(settings,()=>({apiKey,fetch:send})),invalid)
  }
  assert.deepEqual(configureProvider(settings,()=>({apiKey:marker,fetch:undefined as never})),invalid)
  assert.equal(attempts,0)
})

test('construction sends nothing and decide projects the precise bounded context to the fixed endpoint',async()=>{
  const calls:{url:string,init:RequestInit}[]=[]
  const model=setup(async(url,init)=>{
    calls.push({url:String(url),init:init??{}})
    return response('get_menu',{restaurant_id:'R001'})
  },15000)
  assert.equal(calls.length,0)
  const history=Array.from({length:6},(_,n)=>({message:'fixture '+n,action:'review',internal:'omit-me'}))
  const synthetic={message:'no peanuts',history,account:'omit-me',address:'omit-me',bearer:'omit-me',
    // R35: plain catalogue names and the limits profile are sent; markup names, descriptions and extras are not.
    cart:[{id:'D0001',quantity:2,price:100,name:'Masala Dosa'}],
    choices:[{id:'D0002',restaurant:'R001',price:200,spice:2,name:'<b>omit-me</b>',description:'omit-me'}],
    profile:{budget:500,cap:299,etaMinutes:null,meal:'dinner'}}
  assert.deepEqual(await model.decide(synthetic,signal),{tool:'get_menu',restaurant_id:'R001'})
  assert.equal(calls.length,1)
  const [{url,init}]=calls
  assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-fixture:generateContent')
  assert.equal(init.method,'POST')
  assert.equal(init.redirect,'error')
  assert.equal(init.cache,'no-store')
  assert.equal(init.credentials,'omit')
  const headers=new Headers(init.headers)
  assert.deepEqual([...headers.keys()].sort(),['content-type','x-goog-api-key'])
  assert.equal(headers.get('content-type'),'application/json')
  assert.ok(headers.get('x-goog-api-key')===marker)
  assert.doesNotMatch(String(init.body),/omit-me|fixture-only|confirmation_id|challenge_id/)
  const body=JSON.parse(String(init.body))
  assert.deepEqual(Object.keys(body).sort(),['contents','generationConfig','systemInstruction','toolConfig','tools'])
  assert.equal(body.contents.length,1)
  assert.equal(body.contents[0].role,'user')
  assert.deepEqual(JSON.parse(body.contents[0].parts[0].text),{
    message:'no peanuts',history:history.slice(-4).map(({message,action})=>({message,action})),
    cart:[{id:'D0001',name:'Masala Dosa',quantity:2,price:100}],choices:[{id:'D0002',restaurant:'R001',price:200,spice:2}],
    profile:{budget:500,cap:299,eta_minutes:null,meal:'dinner'},
  })
  assert.deepEqual(body.tools[0].functionDeclarations.map((d:{name:string})=>d.name),[
    'clarify','search_restaurants','get_menu','view_cart','add_to_cart','swap_milder',
    'preview_order','track_order','request_cancel','reply','suggest','last_order','usual',
  ])
  assert.deepEqual(body.toolConfig,{functionCallingConfig:{mode:'ANY'}})
  assert.deepEqual(body.generationConfig,{candidateCount:1,maxOutputTokens:512})
})

test('no implicit retry or leakage on abort, timeout, provider failure or forbidden tool',async()=>{
  const failure={message:'Model request unavailable'}
  let attempts=0
  const stalled=setup(()=>{attempts++;return new Promise<Response>(()=>{})},20)
  await assert.rejects(stalled.decide(input,AbortSignal.abort()),failure)
  assert.equal(attempts,0)
  await assert.rejects(stalled.decide(input,signal),failure)
  assert.equal(attempts,1)
  for (const bad of [()=>{throw Error(marker+input.message)},()=>new Response(marker,{status:429}),
    ()=>response('place_order'),()=>response('cancel_order'),()=>response('preview_order',{approved:true})]) {
    let count=0
    const model=setup(async()=>{count++;return bad()})
    await assert.rejects(model.decide(input,signal),failure)
    assert.equal(count,1)
  }
})

test('local dietary preferences stay out of model context and checkout remains gated',async()=>{
  const f=fixture(1)
  f.tools.checkout=false
  const contexts:ModelInput[]=[]
  const model=setup(async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    contexts.push(JSON.parse(body.contents[0].parts[0].text))
    return response('preview_order')
  })
  const options={tools:f.tools,model,signal,now:()=>now,profileVersion:1,emit:()=>{}}
  await turn(f.state,'I am vegetarian',options)
  assert.equal(contexts.length,0)
  await turn(f.state,'review my order',options) // R35: free wording (exact "checkout" is a fast path)
  await turn(f.state,'yes',options)
  assert.equal(contexts.length,1)
  assert.equal(f.state.useHistory,false)
  assert.deepEqual(contexts[0].history,[])
  assert.ok(f.state.limits.diets.has('veg'))
  assert.deepEqual(f.argsFor('preview_order'),[])
  assert.deepEqual(f.argsFor('place_order'),[])
})

// R16 P1. Capture only synthetic request bodies, never headers or real user data.
function conversation() {
  const f=fixture(1)
  const sent:ModelInput[]=[]
  const model=setup(async(_,init)=>{
    sent.push(JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text))
    return response('view_cart')
  })
  const send=(message:string)=>turn(f.state,message,{tools:f.tools,model,signal,now:()=>now,
    profileVersion:f.stats.profile,emit:()=>{}})
  return {f,sent,send}
}

for (const [name,message] of [
  ['address','show my cart, I live at 12 Synthetic Road flat 4B'],
  ['health','I have diabetes, show my cart'],
  ['unsupported allergy','I cannot eat sesame'],
  ['mixed restriction','I cannot eat peanuts and sesame'],
]) test('P1 held '+name+' stays out of later track, cancel and remove turns',async()=>{
  const {f,sent,send}=conversation()
  await send('')
  await send(message)
  assert.ok(f.state.limits.hold)
  assert.equal(sent.length,0)
  await send('track TEST-1')
  assert.equal(JSON.stringify(sent).includes(message),false)
  assert.deepEqual(f.state.history,[])
  assert.deepEqual(f.argsFor('track_order'),[{order_id:'TEST-1'}])
  await send('cancel TEST-1')
  assert.deepEqual(f.argsFor('cancel_order'),[])
  await send('no')
  await send('yes')
  assert.deepEqual(f.argsFor('cancel_order'),[])
  await send('cancel TEST-1')
  await send('yes')
  assert.deepEqual(f.argsFor('cancel_order'),[{order_id:'TEST-1'}])
  await send('checkout')
  await send('yes')
  assert.equal(f.stats.placed,0)
  assert.deepEqual(f.argsFor('preview_order'),[])
  await send('remove D0001')
  assert.equal(f.cart.size,0)
  assert.ok(f.state.limits.hold)
  if (name==='mixed restriction') assert.ok(f.state.limits.covered?.includes('peanut'))
  assert.equal(sent.length,0)
  assert.deepEqual(f.state.history,[])
})

test('P1 management prefixes cannot forward a mixed disclosure or silently choose an order',async()=>{
  for (const message of ['track TEST-1, I have diabetes','cancel it, I live at 12 Synthetic Road',
    'remove D0001 and avoid sesame','cancel TEST-1 or TEST-2','track 1234567890']) {
    const {f,sent,send}=conversation()
    f.state.lastOrder='TEST-1'
    await send(message)
    await send('yes')
    assert.ok(f.state.limits.hold)
    assert.equal(sent.length,0)
    for (const tool of ['track_order','cancel_order','add_to_cart'] as const) assert.deepEqual(f.argsFor(tool),[])
  }
})

test('P1 a hold cannot override disabled checkout or a changed cart, and never uses an implicit model',async()=>{
  const {f,sent,send}=conversation()
  f.state.lastOrder='TEST-1'
  await send('show menu')
  assert.equal(sent.length,1)
  await send('I cannot eat sesame')
  assert.deepEqual(f.state.history,[])
  f.tools.checkout=false
  await send('track it')
  await send('cancel my order')
  await send('yes')
  assert.deepEqual(f.argsFor('track_order'),[])
  assert.deepEqual(f.argsFor('cancel_order'),[])
  f.tools.checkout=true
  await send('track it')
  assert.deepEqual(f.argsFor('track_order'),[{order_id:'TEST-1'}])
  await send('cancel it')
  assert.equal(f.state.pending?.kind,'cancel')
  f.stats.revision++
  await send('yes')
  await send('yes')
  assert.deepEqual(f.argsFor('cancel_order'),[])
  assert.equal(sent.length,1)
})

test('P1 held tracking uses the exact UUID and rejects a mismatched result before cancellation',async()=>{
  const {f,sent,send}=conversation()
  const id='12345678-1234-4000-8100-123456789abc'
  f.state.lastOrder='TEST-1'
  await send('I have diabetes, show my cart')
  await send('track '+id)
  await send('cancel order '+id)
  await send('yes')
  assert.deepEqual(f.argsFor('track_order'),[{order_id:id},{order_id:id}])
  // This fixture always returns TEST-1, which cannot authorize cancellation of either ID.
  assert.deepEqual(f.argsFor('cancel_order'),[])
  assert.equal(f.state.pending,undefined)
  assert.equal(sent.length,0)
})

test('R46: a stated allergy is answered locally and never sent to the planner',async()=>{
  const {f,sent,send}=conversation()
  await send('avoid peanuts')
  await send('view cart')
  assert.equal(f.state.useHistory,false)
  assert.deepEqual(f.state.limits.covered,['peanut'])
  assert.deepEqual(sent,[])
  assert.deepEqual(f.state.history,[])
})

test('P1 a recoverable food question never enters later provider history, normal model turns still do',async()=>{
  const {f,sent,send}=conversation()
  // R35: with an AI planner, an unfamiliar dish-like request with no dietary cue is the planner's to interpret
  // (R31c searched it locally). It is sent as the current message only; no hold or restriction is created.
  await send('I want kottu')
  assert.equal(f.state.limits.hold,false)
  assert.equal(sent.length,1)
  assert.equal(sent[0].message,'I want kottu')
  // A new chat starts provider history again.
  await send('start new chat')
  await send('show menu')
  await send('what is in the basket')
  assert.equal(sent.length,3)
  assert.deepEqual(sent[1].history,[])
  assert.deepEqual(sent[2].history.map(h=>h.message),['show menu'])
  assert.doesNotMatch(JSON.stringify(sent.slice(1)),/kottu|food only/)
})

test('P1 amount clarification, failed cart read and unsupported saved restriction cannot seed later context',async()=>{
  const {f,sent,send}=conversation()
  await send('under 1.5')
  await send('hours')
  const original=f.tools.call
  f.tools.call=async()=>{throw Error('synthetic interruption')}
  await send('find dinner')
  f.tools.call=async(t,a)=>{
    const r=await original(t,a)
    if (t==='view_cart') Object.assign(r.data as object,{active_restrictions:{diet:'veg',allergens:[],unrecognized_allergens:['sesame']}})
    return r
  }
  await send('find curry')
  await send('track it')
  f.tools.call=original
  // R46: the saved restrictions are part of the turn snapshot, so the first message after they change only says so.
  await send('what is in the basket')
  assert.equal(sent.length,0)
  await send('what is in the basket')
  assert.equal(sent.length,1)
  assert.equal(sent[0].message,'what is in the basket')
  assert.deepEqual(sent[0].history,[])
})

test('P2 model context is scoped to a profile revision, explicit exclusions survive the change',async()=>{
  const {f,sent,send}=conversation()
  await send('I am vegetarian')
  await send('show menu')
  assert.ok(f.state.limits.diets.has('veg'))
  assert.ok(f.state.history.length)
  f.stats.profile++
  await send('')
  await send('what is in the basket')
  assert.equal(sent.length,2)
  assert.deepEqual(sent.at(-1)?.history,[])
  assert.ok(f.state.limits.diets.has('veg'))
  assert.equal(f.stats.placed,0)
})
