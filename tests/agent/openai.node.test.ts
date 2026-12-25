// Groq adapter (OpenAI-compatible) with a fake network function. R45: xAI Grok was removed (now 'unsupported'). No real request, key or provider.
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
    const r = modelFromEnv({GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'llama-test/versatile', GROQ_API_KEY:marker}, send)
    await assert.rejects(r.model!.decide(input, new AbortController().signal), /^Error: Model request unavailable$/, JSON.stringify(payload).slice(0, 120))
  }
})

test('groq settings fail closed: bad model id, bad timeout, missing key; xai is no longer a provider', () => {
  const never = (() => { throw Error('no request expected') }) as unknown as typeof fetch
  for (const values of [
    {GENIE_MODEL_PROVIDER:'groq', GROQ_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'llama-x', GENIE_MODEL_TIMEOUT_MS:'40000', GROQ_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'bad model', GROQ_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'llama-x', GEMINI_API_KEY:marker},
    {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'llama-x', XAI_API_KEY:marker},
  ]) assert.deepEqual(modelFromEnv(values, never), {status:'invalid', model:null}, JSON.stringify(values))
  assert.equal(modelFromEnv({GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'llama-x', GENIE_MODEL_TIMEOUT_MS:'25000', GROQ_API_KEY:marker}, never).status, 'configured')
  assert.equal(modelFromEnv({GENIE_MODEL_PROVIDER:'Grok', GENIE_MODEL:'grok-test', XAI_API_KEY:marker}, never).status, 'unsupported')
  const {e, reads} = env({GENIE_MODEL_PROVIDER:'xai', GENIE_MODEL:'grok-test', XAI_API_KEY:marker})
  assert.deepEqual(modelFromEnv(e, never), {status:'unsupported', model:null})
  assert.deepEqual(reads, [], 'R45: an xAI key is never read')
})

// R35: gpt-oss reasoning settings, the measurement hook, the fallback planner and the layer-3 writer.
test('groq gpt-oss: low reasoning by default, hidden reasoning, usage recorded without key or text', async () => {
  const {createOpenAICompatibleModel} = await import('../../src/agent/openai.server.ts')
  const payload = {...reply([call('suggest', {spice:'mild'})]), usage:{prompt_tokens:900, completion_tokens:60}}
  const {send, seen} = network(payload)
  const usage:unknown[] = []
  const m = createOpenAICompatibleModel({provider:'groq', model:'openai/gpt-oss-120b', apiKey:marker, fetch:send, onUsage:u => usage.push(u)})
  assert.equal(m.conversational, true)
  assert.deepEqual(await m.decide(input, new AbortController().signal), {tool:'suggest', spice:'mild'})
  assert.equal(seen[0].body.reasoning_effort, 'low')
  assert.equal(seen[0].body.include_reasoning, false)
  assert.equal(seen[0].body.max_tokens, 1024)
  assert.equal(usage.length, 1)
  const u = usage[0] as Record<string, unknown>
  assert.deepEqual({...u, ms:0}, {role:'planner', model:'openai/gpt-oss-120b', status:200, ms:0, promptTokens:900, completionTokens:60})
  assert.doesNotMatch(JSON.stringify(usage), new RegExp(marker + '|biryani'))
  const medium = network(payload)
  await createOpenAICompatibleModel({provider:'groq', model:'openai/gpt-oss-20b', apiKey:marker, fetch:medium.send, reasoningEffort:'medium'})
    .decide(input, new AbortController().signal)
  assert.equal(medium.seen[0].body.reasoning_effort, 'medium')
  assert.throws(() => createOpenAICompatibleModel({provider:'groq', model:'openai/gpt-oss-20b', apiKey:marker, fetch:send, reasoningEffort:'max' as never}))
})

test('a rate limit is recorded and fails closed; a throwing hook never breaks the turn', async () => {
  const {createOpenAICompatibleModel} = await import('../../src/agent/openai.server.ts')
  const usage:{status:number}[] = []
  const limited = network({error:{message:'rate limit'}}, {status:429})
  const m = createOpenAICompatibleModel({provider:'groq', model:'openai/gpt-oss-120b', apiKey:marker, fetch:limited.send, onUsage:u => usage.push(u)})
  await assert.rejects(m.decide(input, new AbortController().signal), {message:'Model request unavailable'})
  assert.deepEqual(usage.map(u => u.status), [429])
  const ok = network(reply([call('view_cart', {})]))
  const n = createOpenAICompatibleModel({provider:'groq', model:'openai/gpt-oss-120b', apiKey:marker, fetch:ok.send, onUsage:() => { throw Error('hook') }})
  assert.deepEqual(await n.decide(input, new AbortController().signal), {tool:'view_cart'})
})

test('non-gpt-oss models get no reasoning fields', async () => {
  const {createOpenAICompatibleModel} = await import('../../src/agent/openai.server.ts')
  for (const [provider, model] of [['groq', 'llama-test/versatile']] as const) {
    const {send, seen} = network(reply([call('view_cart', {})]))
    await createOpenAICompatibleModel({provider, model, apiKey:marker, fetch:send}).decide(input, new AbortController().signal)
    assert.equal(Object.hasOwn(seen[0].body, 'reasoning_effort'), false)
    assert.equal(Object.hasOwn(seen[0].body, 'include_reasoning'), false)
    assert.equal(seen[0].body.max_tokens, 512)
  }
})

test('environment: fallback planner by default, writer only when named, writer needs an OpenAI-compatible provider', () => {
  const send = network({}).send
  const base = {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'openai/gpt-oss-120b', GROQ_API_KEY:marker}
  const a = modelFromEnv(base, send)
  assert.equal(a.status, 'configured')
  assert.ok(a.model!.fallback)
  assert.equal(a.model!.writer, undefined)
  assert.equal(modelFromEnv({...base, GENIE_FALLBACK:'off'}, send).model!.fallback, undefined)
  assert.ok(modelFromEnv({...base, GENIE_WRITER_MODEL:'openai/gpt-oss-20b'}, send).model!.writer)
  assert.equal(modelFromEnv({...base, GENIE_WRITER_MODEL:'bad model id?'}, send).status, 'invalid')
  assert.equal(modelFromEnv({GENIE_MODEL_PROVIDER:'gemini', GENIE_MODEL:'gemini-test', GEMINI_API_KEY:marker, GENIE_WRITER_MODEL:'x'}, send).status, 'invalid')
  assert.equal(modelFromEnv({GENIE_MODEL_PROVIDER:'local', GENIE_WRITER_MODEL:'x'}, send).model!.writer, undefined)
})

test('writer: plain text out, facts in, no tools; any malformed reply fails', async () => {
  const {createOpenAICompatibleWriter} = await import('../../src/agent/openai.server.ts')
  const facts = {message:'surprise me', cap:null, options:[{name:'Rice', restaurant:'Kitchen', price:200, rating:4.2, spice:1, eta:25}]}
  const good = {choices:[{index:0, finish_reason:'stop', message:{role:'assistant', content:' Rice at ₹200 is a gentle pick. Want it? '}}], usage:{prompt_tokens:300, completion_tokens:40}}
  const {send, seen} = network(good)
  const usage:{role:string}[] = []
  const w = createOpenAICompatibleWriter({provider:'groq', model:'openai/gpt-oss-20b', apiKey:marker, fetch:send, onUsage:u => usage.push(u)})
  assert.equal(await w.write(facts, new AbortController().signal), 'Rice at ₹200 is a gentle pick. Want it?')
  assert.equal(Object.hasOwn(seen[0].body, 'tools'), false)
  assert.deepEqual(JSON.parse(String((seen[0].body.messages as {content:string}[])[1].content)), facts)
  assert.deepEqual(usage.map(u => u.role), ['writer'])
  for (const bad of [
    {choices:[{finish_reason:'length', message:{content:'cut'}}]},
    {choices:[{finish_reason:'stop', message:{content:''}}]},
    {choices:[{finish_reason:'stop', message:{content:null, tool_calls:[call('place_order', {})]}}]},
    {choices:[]},
  ]) {
    const n = network(bad)
    await assert.rejects(createOpenAICompatibleWriter({provider:'groq', model:'openai/gpt-oss-20b', apiKey:marker, fetch:n.send})
      .write(facts, new AbortController().signal), {message:'Writer unavailable'})
  }
  await assert.rejects(w.write({...facts, options:[]}, new AbortController().signal), {message:'Writer unavailable'})
})

test('optional enum fields accept null in the provider schema (Groq tool_use_failed on {"spice":null})', async () => {
  const {send, seen} = network(reply([call('suggest', {cuisine:null, query:null, spice:null})]))
  const {createOpenAICompatibleModel} = await import('../../src/agent/openai.server.ts')
  const m = createOpenAICompatibleModel({provider:'groq', model:'openai/gpt-oss-120b', apiKey:marker, fetch:send})
  assert.deepEqual(await m.decide(input, new AbortController().signal), {tool:'suggest'})
  const tools = seen[0].body.tools as {function:{name:string, parameters:{properties:Record<string, {enum?:unknown[], type:unknown}>}}}[]
  const suggest = tools.find(t => t.function.name === 'suggest')!.function.parameters.properties
  assert.deepEqual(suggest.spice.enum, ['mild', 'spicy', null])
  const reply_ = tools.find(t => t.function.name === 'reply')!.function.parameters.properties
  assert.deepEqual(reply_.intent.enum, ['greeting', 'thanks', 'help', 'out_of_scope', 'chat'], 'required enums stay non-null')
})

test('hybrid chips: next is validated beside the action, offered only on 3 actions, and dropped when quota is low', async () => {
  const {createOpenAICompatibleModel, plenty, quotaFrom} = await import('../../src/agent/openai.server.ts')
  const make = (payload:unknown, headers:Record<string, string> = {}) => {
    const seen:Record<string, unknown>[] = []
    const send = (async (_url:string, req:RequestInit) => {
      seen.push(JSON.parse(String(req.body)))
      return new Response(JSON.stringify(payload), {status:200, headers:{'content-type':'application/json', ...headers}})
    }) as typeof fetch
    const m = createOpenAICompatibleModel({provider:'groq', model:'openai/gpt-oss-120b', apiKey:marker, fetch:send})
    m.aiChips = true
    return {seen, m}
  }
  const signal = new AbortController().signal
  let t = make(reply([call('suggest', {cuisine:'Chinese', next:['Add the first one', 'Something mild']})]))
  assert.deepEqual(await t.m.decide(input, signal), {tool:'suggest', cuisine:'Chinese', next:['Add the first one', 'Something mild']})
  t = make(reply([call('search_restaurants', {query:'dosa', next:['Surprise me']})]))
  assert.deepEqual(await t.m.decide(input, signal), {tool:'search_restaurants', args:{query:'dosa'}, next:['Surprise me']})
  t = make(reply([call('reply', {intent:'greeting', next:null})]))
  assert.deepEqual(await t.m.decide(input, signal), {tool:'reply', intent:'greeting'})
  const names = (body:Record<string, unknown>) => (body.tools as {function:{name:string, parameters:{properties:Record<string, unknown>}}}[])
    .filter(x => 'next' in x.function.parameters.properties).map(x => x.function.name).sort()
  assert.deepEqual(names(t.seen[0]), ['reply', 'search_restaurants', 'suggest'])
  for (const bad of [['yes'], ['Checkout', 'Checkout'], ['1', '2', 'Checkout'], 'Checkout', [1]]) {
    t = make(reply([call('suggest', {next:bad})]))
    await assert.rejects(t.m.decide(input, signal), /unavailable/, JSON.stringify(bad))
  }
  t = make(reply([call('view_cart', {next:['Checkout']})]))
  await assert.rejects(t.m.decide(input, signal), /unavailable/, 'not offered on other actions')
  // Quota gate: after a reply reporting under 20% of daily requests (or under 2,000 tokens) left, the field is dropped.
  t = make(reply([call('suggest', {})]), {'x-ratelimit-limit-requests':'100', 'x-ratelimit-remaining-requests':'19', 'x-ratelimit-remaining-tokens':'7000'})
  await t.m.decide(input, signal)
  await t.m.decide(input, signal)
  assert.deepEqual(names(t.seen[0]), ['reply', 'search_restaurants', 'suggest'])
  assert.deepEqual(names(t.seen[1]), [])
  assert.ok(JSON.stringify(t.seen[1]).length < JSON.stringify(t.seen[0]).length)
  // Off by default (and from the environment unless GENIE_AI_CHIPS=on): no field, no prompt line.
  const {NEXT_LINE} = await import('../../src/agent/gemini.server.ts')
  t = make(reply([call('suggest', {})]))
  t.m.aiChips = undefined
  await t.m.decide(input, signal)
  assert.deepEqual(names(t.seen[0]), [])
  assert.ok(!JSON.stringify(t.seen[0]).includes(NEXT_LINE))
  t = make(reply([call('suggest', {})]))
  await t.m.decide(input, signal)
  assert.ok(JSON.stringify(t.seen[0]).includes(NEXT_LINE.slice(0, 40)))
  const base = {GENIE_MODEL_PROVIDER:'groq', GENIE_MODEL:'openai/gpt-oss-120b', GROQ_API_KEY:marker}
  // R44: the environment no longer turns on the R35 planner picks; it turns on the chip writer (default on, "off" = code).
  assert.equal(modelFromEnv(base, fetch).model!.aiChips, undefined)
  assert.equal(modelFromEnv({...base, GENIE_AI_CHIPS:'on'}, fetch).model!.aiChips, undefined)
  assert.equal(typeof modelFromEnv(base, fetch).model!.suggester?.suggest, 'function')
  assert.equal(modelFromEnv({...base, GENIE_AI_CHIPS:'off'}, fetch).model!.suggester, undefined)
  assert.equal(modelFromEnv({GENIE_MODEL_PROVIDER:'local'}, fetch).model!.suggester, undefined)
  const bad = modelFromEnv({...base, GENIE_SUGGEST_MODEL:'bad model id!'}, fetch)
  assert.equal(bad.status, 'configured', 'an invalid chip model leaves chips to code and keeps the chat')
  assert.equal(bad.model!.suggester, undefined)
  assert.equal(plenty(undefined), true)
  assert.equal(plenty(quotaFrom(new Headers())), true, 'no headers: unknown never counts as low')
  assert.equal(plenty(quotaFrom(new Headers({'x-ratelimit-remaining-tokens':'1999'}))), false)
  assert.equal(plenty(quotaFrom(new Headers({'x-ratelimit-limit-requests':'100', 'x-ratelimit-remaining-requests':'20'}))), true)
})
