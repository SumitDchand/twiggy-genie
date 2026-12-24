import test from 'node:test'
import assert from 'node:assert/strict'
import type {ModelInput} from '../../src/agent/contract.ts'
import {createGeminiModel} from '../../src/agent/gemini.server.ts'
import {turn} from '../../src/agent/genie.ts'
import {fixture} from './fixture.ts'

const signal=new AbortController().signal
const input:ModelInput={message:'find dinner',history:[],choices:[],cart:[]}
const marker='fixture-only'
const options={apiKey:marker,model:'gemini-test'}
const failure={message:'Model request unavailable'}
const part=(name:string,args:unknown={})=>({functionCall:{name,args}})
const candidate=(...parts:unknown[])=>({finishReason:'STOP',content:{role:'model',parts}})
const reply=(...parts:unknown[])=>Response.json({candidates:[candidate(...parts)]})
const mock=(send:typeof globalThis.fetch,timeoutMs=1000)=>createGeminiModel({...options,fetch:send,timeoutMs})

test('single REST request projects allowed fields and exposes neither approval tool',async()=>{
  let calls=0
  const model=mock(async(url,init)=>{
    calls++
    assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent')
    assert.equal(init?.redirect,'error')
    assert.equal(init?.cache,'no-store')
    assert.equal(init?.credentials,'omit')
    assert.equal(init?.method,'POST')
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'),marker)
    const body=JSON.parse(String(init?.body))
    const context=JSON.parse(body.contents[0].parts[0].text)
    assert.equal(context.history.length,4)
    assert.equal(body.generationConfig.maxOutputTokens,512)
    assert.equal(body.toolConfig.functionCallingConfig.mode,'ANY')
    assert.doesNotMatch(String(init?.body),/fixture-only|hidden-profile|place_order|cancel_order|confirmation_id/)
    return reply(part('search_restaurants',{query:'rice',max_price:300}))
  })
  // R35: plain catalogue names are sent; a name with markup and any field outside the contract are not.
  const extra={...input,address:'hidden-profile',history:Array(7).fill({message:'rice',action:'review'}),
    choices:[{id:'D0001',restaurant:'R001',price:300,spice:1,name:'<b>hidden-profile</b>'}]} as ModelInput
  assert.deepEqual(await model.decide(extra,signal),{tool:'search_restaurants',args:{query:'rice',max_price:300}})
  assert.equal(calls,1)
})

test('malformed or large inputs and model path injection never reach fetch',async()=>{
  let calls=0
  const send=async()=>{calls++;return reply(part('view_cart'))}
  assert.throws(()=>createGeminiModel({...options,fetch:send,model:'gemini-test?other=1'}))
  assert.throws(()=>createGeminiModel({...options,fetch:send,apiKey:''}))
  assert.throws(()=>createGeminiModel({...options,fetch:send,timeoutMs:30000}))
  const model=mock(send)
  for (const bad of [{message:' '},{message:'x'.repeat(1001)},{history:Array(11).fill({message:'x',action:'review'})},
    {message:'界'.repeat(1000),history:Array(4).fill({message:'界'.repeat(1000),action:'review'})}])
    await assert.rejects(model.decide({...input,...bad},signal),failure)
  await assert.rejects(model.decide(input,AbortSignal.abort()),failure)
  assert.equal(calls,0)
})

test('non-success, blocked, truncated, duplicate, forbidden and ill-typed results fail without retries',async()=>{
  const ok=part('view_cart')
  const cases=[
    ...[401,429,503].map(status=>new Response('private response',{status})),
    new Response('bad',{headers:{'content-type':'application/json'}}),
    Response.json({candidates:[{...candidate(ok),finishReason:'MAX_TOKENS'}]}),
    Response.json({candidates:[{...candidate(ok),finishReason:'SAFETY'}]}),
    Response.json({candidates:[candidate(ok),candidate(ok)]}),
    reply(),reply(ok,ok),reply({text:'yes'}),reply({...ok,text:'yes'}),
    reply(part('place_order')),reply(part('cancel_order')),reply(part('constructor')),
    reply(part('preview_order',{approved:true})),reply(part('get_menu',{restaurant_id:'R99'})),
    reply(part('add_to_cart',{mode:'set',quantity:51})),reply(part('add_to_cart',{mode:'add',quantity:0})),
    reply(part('preview_order',{max_total:2.1})),reply(part('swap_milder',{dish_id:'bad'})),
    reply(part('search_restaurants',{query:'x'.repeat(101)})),reply(part('view_cart',null)),
    reply(part('clarify',{slot:'unknown'})),
  ]
  for (const response of cases) {
    let attempts=0
    const model=mock(async()=>{attempts++;return response})
    await assert.rejects(model.decide(input,signal),failure)
    assert.equal(attempts,1)
  }
  await assert.rejects(mock(async()=>{throw Error(marker+input.message)}).decide(input,signal),failure)
})

test('reject declared size and oversized chunks without trusting Content-Length',async()=>{
  const declared=reply(part('view_cart'))
  declared.headers.set('content-length','32769')
  await assert.rejects(mock(async()=>declared).decide(input,signal),failure)
  let cancelled=false
  const body=new ReadableStream({
    start(c){c.enqueue(new Uint8Array(32000));c.enqueue(new Uint8Array(769))},
    cancel(){cancelled=true},
  })
  const streamed=new Response(body,{headers:{'content-type':'application/json'}})
  await assert.rejects(mock(async()=>streamed).decide(input,signal),failure)
  assert.ok(cancelled)
})

test('timeout and caller abort cover unresponsive fetch and stalled response body',async()=>{
  const stalled=mock(()=>new Promise<Response>(()=>{}),15)
  await assert.rejects(stalled.decide(input,signal),failure)
  const caller=new AbortController()
  let cancelled=false
  const body=new ReadableStream({cancel(){cancelled=true}})
  const model=mock(async()=>new Response(body,{headers:{'content-type':'application/json'}}))
  const pending=model.decide(input,caller.signal)
  await new Promise(resolve=>setImmediate(resolve))
  caller.abort(Error('private reason'))
  await assert.rejects(pending,failure)
  assert.ok(cancelled)
})

test('mocked proposal can preview but only a fresh user yes takes the controller placement path',async()=>{
  const f=fixture(1)
  let requests=0
  const model=mock(async()=>{requests++;return reply(part('preview_order'))})
  const options={tools:f.tools,model,signal,now:()=>f.stats.time,profileVersion:1,emit:()=>{}}
  // R35: an exact "checkout" is a fast path for AI planners, so free wording exercises the planner here.
  await turn(f.state,'review my order',options)
  assert.equal(f.stats.placed,0)
  await turn(f.state,'yes',options)
  assert.equal(requests,1)
  assert.equal(f.stats.placed,1)
})
