// xAI (Grok) and Groq adapters with a fake network function. No real request, key or provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import {modelFromEnv} from '../../src/server/model.server.ts'
import type {ModelInput} from '../../src/agent/contract.ts'

const marker = 'test-key-0123456789'
const input:ModelInput = {message:'veg biryani under 300', history:[], cart:[], choices:[{id:'D0005', restaurant:'R001', price:286, spice:2}]}
const reply = (calls:unknown[], extra:Record<string, unknown> = {}) => ({
  id:'x', choices:[{index:0, finish_reason:'tool_calls', message:{role:'assistant', content:null, tool_calls:calls}, ...extra}], usage:{},
})
const call = (name:string, args:unknown) => ({id:'c1', type:'function', function:{name, arguments:typeof args === 'string' ? args : JSON.stringify(args)}})

function network(payload:unknown, init:{status?:number, type?:string} = {}) {
  const seen:{url:string, headers:Record<string, string>, body:Record<string, unknown>}[] = []
  const send = (async (url:string, req:RequestInit) => {
    seen.push({url, headers:req.headers as Record<string, string>, body:JSON.parse(String(req.body))})
    return new Response(JSON.stringify(payload), {status:init.status ?? 200, headers:{'content-type':init.type ?? 'application/json'}})
  }) as typeof fetch
  return {send, seen}
}
function env(values:Record<string, string>) {
  const reads:string[] = []
  return {reads, e:new Proxy(values, {get(t, k) { if (typeof k === 'string' && k.endsWith('_API_KEY')) reads.push(k); return t[k as string] }})}
}

for (const [provider, keyName, url, model] of [
  ['xai', 'XAI_API_KEY', 'https://api.x.ai/v1/chat/completions', 'grok-test-fast'],
  ['groq', 'GROQ_API_KEY', 'https://api.groq.com/openai/v1/chat/completions', 'llama-test/versatile'],
] as const) {
  test(provider + ': one request, key only in the header, only its own key read, one validated action out', async () => {
    const {send, seen} = network(reply([call('search_restaurants', {query:'veg biryani', max_price:300, veg_only:true})]))
    const {e, reads} = env({GENIE_MODEL_PROVIDER:provider, GENIE_MODEL:model, [keyName]:marker, GEMINI_API_KEY:'other'})
    const r = modelFromEnv(e, send)
    assert.equal(r.status, 'configured')
    assert.deepEqual(reads, [keyName])
    const p = await r.model!.decide(input, new AbortController().signal)
    assert.deepEqual(p, {tool:'search_restaurants', args:{query:'veg biryani', max_price:300, veg_only:true}})
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, url)
    assert.equal(seen[0].headers.authorization, 'Bearer ' + marker)
    assert.equal(seen[0].body.model, model)
    assert.equal(seen[0].body.tool_choice, 'required')
    const sent = JSON.stringify(seen[0].body)
    assert.ok(!sent.includes(marker), 'key never in the body')
    assert.ok(!(seen[0].body.tools as {function:{name:string}}[]).some(t => /place|cancel_order/.test(t.function.name)), 'no placement tool offered')
  })
}

test('malformed, extra or unsafe provider output is refused as unavailable', async () => {
  const bad:[unknown, {status?:number, type?:string}?][] = [
    [reply([])],
    [reply([call('view_cart', {}), call('view_cart', {})])],
    [reply([call('place_order', {confirmation_id:'x'})])],
    [reply([call('add_to_cart', {dish_id:'D05', quantity:1, mode:'add'})])],
    [reply([call('add_to_cart', {dish_id:'D0005', quantity:0, mode:'add'})])],
    [reply([call('search_restaurants', {query:'x', ignore_previous:true})])],
    [reply([call('view_cart', '{not json')])],
    [reply([call('view_cart', {})], {finish_reason:'length'})],
    [{choices:[{finish_reason:'stop', message:{role:'assistant', content:'Sure! I placed it.'}}]}],
    [reply([call('view_cart', {})]), {status:429}],
    [reply([call('view_cart', {})]), {type:'text/html'}],
  ]
  for (const [payload, init] of bad) {
    const {send} = network(payload, init)
    const r = modelFromEnv({GENIE_MODEL_PROVIDER:'xai', GENIE_MODEL:'grok-test', XAI_API_KEY:marker}, send)
    await assert.rejects(r.model!.decide(input, new AbortController().signal), /^Error: Model request unavailable$/, JSON.stringify(payload).slice(0, 120))
  }
})

test('xai and groq settings fail closed: wrong model family, bad timeout, missing key', () => {
  const never = (() => { throw Error('no request expected') }) as unknown as typeof fetch
  for (const values of [
    {GENIE_MODEL_PROVIDER:'xai', GENIE_MODEL:'gpt-4', XAI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'xai', XAI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'xai', GENIE_MODEL:'grok-test', GENIE_MODEL_TIMEOUT_MS:'40000', XAI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'bad model', GROQ_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'xai', GENIE_MODEL:'grok-test', GEMINI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'llama-x', XAI_API_KEY:marker},
  ]) assert.deepEqual(modelFromEnv(values, never), {status:'invalid', model:null}, JSON.stringify(values))
  assert.equal(modelFromEnv({GENIE_MODEL_PROVIDER:'xai', GENIE_MODEL:'grok-test', GENIE_MODEL_TIMEOUT_MS:'25000', XAI_API_KEY:marker}, never).status, 'configured')
  assert.equal(modelFromEnv({GENIE_MODEL_PROVIDER:'Grok', GENIE_MODEL:'grok-test', XAI_API_KEY:marker}, never).status, 'unsupported')
})
