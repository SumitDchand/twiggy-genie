// R47 (D-18): Groq → Gemini → rule planner failover, with a fake network and a fake clock. No real request or key.
import assert from 'node:assert/strict'
import test from 'node:test'
import {createFailoverModel, isBusy, modelError} from '../../src/agent/failover.ts'
import {modelFromEnv} from '../../src/server/model.server.ts'
import type {GenieModel, ModelInput, Proposal} from '../../src/agent/contract.ts'

const input:ModelInput = {message:'veg biryani under 300', history:[], cart:[], choices:[]}
const signal = new AbortController().signal
const scripted = (name:string, outcomes:(Proposal | 'busy' | 'invalid')[], log:string[]):GenieModel => ({
  conversational:true,
  async decide() {
    log.push(name)
    const next = outcomes.shift() ?? 'busy'
    if (next === 'busy' || next === 'invalid') throw modelError(next)
    return next
  },
})
const search = (query:string):Proposal => ({tool:'search_restaurants', args:{query}})

test('busy primary: the same message goes to the second provider, and the primary rests for the cooldown', async () => {
  let clock = 1_000
  const log:string[] = []
  const m = createFailoverModel(scripted('groq', ['busy', search('a')], log), scripted('gemini', [search('g1'), search('g2')], log),
    {cooldownMs:60_000, now:() => clock})
  assert.deepEqual(await m.decide(input, signal), search('g1'))
  assert.equal(m.cooling(), true)
  clock += 59_999
  assert.deepEqual(await m.decide(input, signal), search('g2'), 'still resting: Groq is not called')
  clock += 1
  assert.equal(m.cooling(), false)
  assert.deepEqual(await m.decide(input, signal), search('a'), 'after the cooldown Groq answers again')
  assert.deepEqual(log, ['groq', 'gemini', 'gemini', 'groq'])
})

test('an answer that failed the action checks moves only that message; no cooldown', async () => {
  const log:string[] = []
  const m = createFailoverModel(scripted('groq', ['invalid', search('a')], log), scripted('gemini', [search('g')], log), {now:() => 5})
  assert.deepEqual(await m.decide(input, signal), search('g'))
  assert.equal(m.cooling(), false)
  assert.deepEqual(await m.decide(input, signal), search('a'))
  assert.deepEqual(log, ['groq', 'gemini', 'groq'])
})

test('both busy: the error reaches the caller (genie.ts then uses the rule planner); a cancelled turn stops at once', async () => {
  const log:string[] = []
  const m = createFailoverModel(scripted('groq', ['busy'], log), scripted('gemini', ['busy'], log))
  await assert.rejects(m.decide(input, signal), e => isBusy(e))
  const stop = new AbortController()
  const slow:GenieModel = {async decide() { stop.abort(); throw modelError('busy') }}
  const n = createFailoverModel(slow, scripted('gemini', [search('g')], log))
  await assert.rejects(n.decide(input, stop.signal))
  assert.deepEqual(log, ['groq', 'gemini'], 'the second provider is not called after the turn was cancelled')
  assert.throws(() => createFailoverModel(slow, slow, {cooldownMs:-1}), /Invalid failover configuration/)
})

test('each provider gets its own copy of the input', async () => {
  const seen:ModelInput[] = []
  const grab = (fail:boolean):GenieModel => ({async decide(i) { seen.push(i); i.history.push({role:'user', text:'tampered'} as never); if (fail) throw modelError('busy'); return search('x') }})
  await createFailoverModel(grab(true), grab(false)).decide(input, signal)
  assert.equal(seen.length, 2)
  assert.notEqual(seen[0], seen[1])
  assert.equal(seen[1].history.length, 1, 'the second copy did not see the first provider’s change')
  assert.deepEqual(input.history, [])
})

// ---- environment wiring with fake Groq and Gemini endpoints ----
const groqReply = (status:number) => new Response(JSON.stringify(status === 200 ? {id:'x', choices:[{index:0, finish_reason:'tool_calls',
  message:{role:'assistant', content:null, tool_calls:[{id:'c', type:'function', function:{name:'view_cart', arguments:'{}'}}]}}], usage:{}} : {error:{}}),
  {status, headers:{'content-type':'application/json'}})
const geminiReply = () => Response.json({candidates:[{finishReason:'STOP', content:{role:'model', parts:[{functionCall:{name:'search_restaurants', args:{query:'dosa'}}}]}}]})
function network(groqStatus:number) {
  const hits:string[] = []
  const send = (async (url:string) => {
    const host = new URL(url).host
    hits.push(host)
    if (host === 'api.groq.com') return groqReply(groqStatus)
    if (host === 'generativelanguage.googleapis.com') return geminiReply()
    throw Error('unexpected host')
  }) as typeof fetch
  return {send, hits}
}
const base = {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'llama-test/versatile', GROQ_API_KEY:'groq-fixture', GENIE_WRITER_MODEL:'llama-test/writer'}
const failover = {GENIE_FAILOVER_PROVIDER:'gemini', GENIE_FAILOVER_MODEL:'gemini-test', GEMINI_API_KEY:'gemini-fixture'}

test('environment: Groq 429 → Gemini answers; while Groq rests, the writer and AI chips skip it', async () => {
  const {send, hits} = network(429)
  const r = modelFromEnv({...base, ...failover}, send)
  assert.equal(r.status, 'configured')
  assert.deepEqual(await r.model!.decide(input, signal), {tool:'search_restaurants', args:{query:'dosa'}})
  assert.deepEqual(hits, ['api.groq.com', 'generativelanguage.googleapis.com'])
  await r.model!.decide(input, signal)
  assert.deepEqual(hits.slice(2), ['generativelanguage.googleapis.com'], 'Groq is resting')
  assert.equal(r.model!.suggester!.tier(), 'off')
  await assert.rejects(r.model!.writer!.write({message:'x', cap:null, options:[]}, signal))
  assert.equal(hits.length, 3, 'the writer made no request')
  assert.ok(r.model!.fallback, 'the rule planner is still the last step')
})

test('environment: a healthy Groq is used alone; without failover settings Gemini is never read or called', async () => {
  const {send, hits} = network(200)
  const r = modelFromEnv({...base, ...failover}, send)
  assert.deepEqual(await r.model!.decide(input, signal), {tool:'view_cart'})
  assert.deepEqual(hits, ['api.groq.com'])
  const reads:string[] = []
  const e = new Proxy({...base, GEMINI_API_KEY:'gemini-fixture'} as Record<string, string>, {get(t, k) { if (k === 'GEMINI_API_KEY') reads.push(k); return t[k as string] }})
  const busy = network(429)
  const only = modelFromEnv(e, busy.send)
  await assert.rejects(only.model!.decide(input, signal), /Model request unavailable/)
  assert.deepEqual(busy.hits, ['api.groq.com'])
  assert.deepEqual(reads, [])
})

test('environment: invalid failover values leave failover off and Groq configured', async () => {
  for (const bad of [{GEMINI_API_KEY:''}, {GENIE_FAILOVER_MODEL:'gpt-4'}, {GENIE_FAILOVER_TIMEOUT_MS:'99999'}, {GENIE_FAILOVER_COOLDOWN_MS:'soon'},
    {GENIE_FAILOVER_PROVIDER:'xai'}]) {
    const {send, hits} = network(429)
    const r = modelFromEnv({...base, ...failover, ...bad}, send)
    assert.equal(r.status, 'configured', JSON.stringify(bad))
    await assert.rejects(r.model!.decide(input, signal))
    assert.deepEqual(hits, ['api.groq.com'], JSON.stringify(bad))
  }
  const gem = modelFromEnv({...failover, GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gemini-test'}, network(200).send)
  assert.equal(gem.status, 'configured', 'failover applies to a Groq primary only; a Gemini primary is unchanged')
})
