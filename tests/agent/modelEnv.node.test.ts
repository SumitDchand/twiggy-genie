// R29: the server model bootstrap (src/server/model.server.ts) and its chat-route wiring. Offline only: synthetic
// environment objects and an in-process transport. No provider, network, key or database.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {modelFromEnv} from '../../src/server/model.server.ts'
import type {ModelInput} from '../../src/agent/contract.ts'

const marker = 'synthetic-key-for-tests'
const input:ModelInput = {message:'show menu', history:[], cart:[], choices:[]}
const never:typeof fetch = async () => { throw Error('no request expected') }
/** An env object that counts reads of the secret. */
function env(values:Readonly<Record<string, string | undefined>>) {
  let reads = 0
  const e = new Proxy({...values}, {get(target, key) {
    if (key === 'GEMINI_API_KEY') reads++
    return Reflect.get(target, key)
  }})
  return {e, reads:() => reads}
}

test('disabled unless GENIE_MODEL_PROVIDER is set; the key is never read while disabled', () => {
  for (const values of [{}, {GEMINI_API_KEY:marker}, {GENIE_MODEL_PROVIDER:'', GEMINI_API_KEY:marker, GENIE_MODEL:'gemini-x'},
    {GENIE_MODEL_PROVIDER:'   ', GEMINI_API_KEY:marker}]) {
    const {e, reads} = env(values)
    assert.deepEqual(modelFromEnv(e, never), {status:'disabled', model:null}, JSON.stringify(Object.keys(values)))
    assert.equal(reads(), 0)
  }
})

test('unsupported providers and invalid settings fail closed; the key is read only after settings validate', () => {
  for (const provider of ['openai', 'Gemini', 'https://example.invalid']) {
    const {e, reads} = env({GENIE_MODEL_PROVIDER:provider, GENIE_MODEL:'gemini-x', GEMINI_API_KEY:marker})
    assert.deepEqual(modelFromEnv(e, never), {status:'unsupported', model:null})
    assert.equal(reads(), 0)
  }
  for (const values of [
    {GENIE_MODEL_PROVIDER:'gemini', GEMINI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gpt-4', GEMINI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gemini-x', GENIE_MODEL_TIMEOUT_MS:'fast', GEMINI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gemini-x', GENIE_MODEL_TIMEOUT_MS:'0', GEMINI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gemini-x', GENIE_MODEL_TIMEOUT_MS:'20000', GEMINI_API_KEY:marker},
  ]) {
    const {e, reads} = env(values)
    assert.deepEqual(modelFromEnv(e, never), {status:'invalid', model:null}, JSON.stringify(values))
    assert.equal(reads(), 0, 'no secret read for invalid settings')
  }
  assert.deepEqual(modelFromEnv({GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gemini-x'}, never), {status:'invalid', model:null},
    'missing key')
  assert.deepEqual(modelFromEnv({GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gemini-x', GEMINI_API_KEY:''}, never),
    {status:'invalid', model:null}, 'empty key')
})

test('configured: construction sends nothing; one decision makes one request with the key only in its header', async () => {
  const calls:{url:string, init:RequestInit}[] = []
  const send:typeof fetch = async (url, init) => {
    calls.push({url:String(url), init:init!})
    return Response.json({candidates:[{finishReason:'STOP', content:{role:'model', parts:[{functionCall:{name:'view_cart', args:{}}}]}}]})
  }
  const {e, reads} = env({GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gemini-fixture', GENIE_MODEL_TIMEOUT_MS:'5000', GEMINI_API_KEY:marker})
  const result = modelFromEnv(e, send)
  assert.equal(result.status, 'configured')
  assert.equal(reads(), 1)
  assert.equal(calls.length, 0, 'construction alone sends nothing')
  const proposal = await result.model!.decide(input, new AbortController().signal)
  assert.deepEqual(proposal, {tool:'view_cart'})
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-fixture:generateContent$/)
  assert.equal(new Headers(calls[0].init.headers).get('x-goog-api-key'), marker)
  assert.doesNotMatch(String(calls[0].init.body), new RegExp(marker), 'the key is not in the body')
})

test('chat route: model comes only from the server bootstrap; no literal provider, key or browser setting', () => {
  const route = readFileSync(new URL('../../app/api/chat/route.ts', import.meta.url), 'utf8')
  assert.match(route, /const provider=modelFromEnv\(process\.env,globalThis\.fetch\)/)
  assert.match(route, /model:provider\.model,/)
  assert.doesNotMatch(route, /GEMINI_API_KEY|x-goog-api-key|model:null/)
  assert.doesNotMatch(route, /console\.\w+\([^)]*provider\.model/, 'never logs the model object')
  const bootstrap = readFileSync(new URL('../../src/server/model.server.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(bootstrap, /console\./, 'the bootstrap logs nothing')
  assert.equal(bootstrap.split('process.env').length - 1, 0, 'the bootstrap takes env as an argument')
  // Checkout has its own default-off switch, independent of the model.
  assert.match(readFileSync(new URL('../../src/agent/mcp.ts', import.meta.url), 'utf8'), /const checkoutApproved=opts\.checkout===true/)
  // R31: the chat and tracking routes share one session helper that opens tools with the same switch.
  assert.match(route, /session:webSession\(store,checkout\)/)
  assert.match(readFileSync(new URL('../../src/server/webSession.ts', import.meta.url), 'utf8'),
    /open:\(signal:AbortSignal\)=>openMcp\(site,bearer,signal,\{checkout\}\)/)
  assert.match(readFileSync(new URL('../../app/api/track/route.ts', import.meta.url), 'utf8'),
    /session:webSession\(postgresAccounts\(database\),checkoutEnabled\(process\.env\)\)/)
  assert.match(readFileSync(new URL('../../app/mcp/route.ts', import.meta.url), 'utf8'),
    /checkout \? createMcpRoute\(checkoutRuntime, \{ checkout: true \}\) : createMcpRoute\(services\)/)
})

test('checkout switch: only the exact value "on" enables S2', async () => {
  const {checkoutEnabled} = await import('../../src/server/features.ts')
  assert.equal(checkoutEnabled({}), false)
  for (const v of ['', 'true', '1', 'ON', 'yes', ' on']) assert.equal(checkoutEnabled({TWIGGY_CHECKOUT:v}), false, v)
  assert.equal(checkoutEnabled({TWIGGY_CHECKOUT:'on'}), true)
})
