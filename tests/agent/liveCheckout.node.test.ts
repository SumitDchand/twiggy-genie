// R29 live regression (production 171c963, Groq): "checkout" read the cart, then the provider rejected the model's
// preview_order call (max_total:null, or no tool call), so no preview appeared. Synthetic tools and network only.
import assert from 'node:assert/strict'
import test from 'node:test'
import {fixture} from './fixture.ts'
import {modelFromEnv} from '../../src/server/model.server.ts'
import type {ModelInput} from '../../src/agent/contract.ts'

test('a failed model call on an exact checkout command still previews; placement still needs its own yes', async () => {
  for (const command of ['checkout', 'Checkout.', 'check out', 'place order', 'place my order', 'please checkout']) {
    const f = fixture(1)
    await f.send('')
    const offer = await f.send(command) // nothing queued: the model call throws, as Groq's 400 did live
    assert.ok(offer.some(e => e.type === 'preview'), command)
    assert.equal(f.inputs.length, 1, 'model consulted first for ' + command)
    assert.ok(!offer.some(e => e.type === 'text' && /couldn’t complete that step/.test(e.text)))
    assert.equal(f.stats.placed, 0)
    await f.send('yes')
    assert.equal(f.stats.placed, 1, command)
  }
})

test('a working model still decides checkout, including a stated cap; other failed turns still fail closed', async () => {
  const f = fixture(1)
  await f.send('')
  f.queue.push({tool:'preview_order', max_total:1500})
  const offer = await f.send('checkout under 1500')
  assert.equal(f.inputs.length, 1)
  assert.ok(offer.some(e => e.type === 'preview'))
  const g = fixture(1)
  await g.send('')
  const failed = await g.send('show me the menu') // not a checkout command: no fallback, nothing written
  assert.ok(failed.some(e => e.type === 'text' && /couldn’t complete that step, and nothing was placed/.test(e.text)))
  assert.ok(!failed.some(e => e.type === 'preview'))
})

const input:ModelInput = {message:'checkout under 900', history:[], cart:[{id:'D0001', quantity:1, price:92}], choices:[]}
const ok = (args:unknown) => ({choices:[{finish_reason:'tool_calls', message:{role:'assistant', content:null,
  tool_calls:[{id:'c', type:'function', function:{name:'preview_order', arguments:JSON.stringify(args)}}]}}]})
const groqRejected = {error:{message:'Tool call validation failed', type:'invalid_request_error', code:'tool_use_failed'}}
function net(...replies:[number, unknown][]) {
  const bodies:Record<string, unknown>[] = []
  const send = (async (_u:string, req:RequestInit) => {
    bodies.push(JSON.parse(String(req.body)))
    const [status, payload] = replies.shift() ?? [500, {}]
    return new Response(JSON.stringify(payload), {status, headers:{'content-type':'application/json'}})
  }) as typeof fetch
  const model = modelFromEnv({GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'test-model', GROQ_API_KEY:'test-key-0123456789'}, send).model!
  return {model, bodies}
}
const decide = (m:ReturnType<typeof net>['model']) => m.decide(input, new AbortController().signal)

test('optional fields may be null (treated as absent); required fields may not', async () => {
  assert.deepEqual(await decide(net([200, ok({max_total:null})]).model), {tool:'preview_order'})
  assert.deepEqual(await decide(net([200, ok({max_total:900})]).model), {tool:'preview_order', max_total:900})
  const bad = net([200, {choices:[{finish_reason:'tool_calls', message:{role:'assistant', content:null, tool_calls:[{id:'c', type:'function',
    function:{name:'add_to_cart', arguments:JSON.stringify({quantity:null, mode:'add'})}}]}}]}])
  await assert.rejects(decide(bad.model), /Model request unavailable/)
  const sent = net([200, ok({})]); await decide(sent.model)
  const tools = sent.bodies[0].tools as {function:{name:string, parameters:{properties:Record<string, {type:unknown}>}}}[]
  const params = (n:string) => tools.find(t => t.function.name === n)!.function.parameters.properties
  assert.deepEqual(params('preview_order').max_total.type, ['integer', 'null'])
  assert.equal(params('add_to_cart').quantity.type, 'integer', 'required fields stay non-null')
})

test('one retry only for a provider tool_use_failed rejection; everything else fails closed', async () => {
  const retried = net([400, groqRejected], [200, ok({})])
  assert.deepEqual(await decide(retried.model), {tool:'preview_order'})
  assert.equal(retried.bodies.length, 2)
  const twice = net([400, groqRejected], [400, groqRejected], [200, ok({})])
  await assert.rejects(decide(twice.model), /Model request unavailable/)
  assert.equal(twice.bodies.length, 2, 'no second retry')
  for (const [status, payload] of [[400, {error:{code:'invalid_api_key'}}], [429, groqRejected], [500, {}]] as [number, unknown][]) {
    const other = net([status, payload], [200, ok({})])
    await assert.rejects(decide(other.model), /Model request unavailable/)
    assert.equal(other.bodies.length, 1, 'no retry for ' + status)
  }
})
