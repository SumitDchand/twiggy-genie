// R44 (D-16): AI-written next-step chips and the predicted next message. Pure checks and the OpenAI-compatible
// adapter with a scripted fetch (no network, no key).
import assert from 'node:assert/strict'
import test from 'node:test'
import {chipText, generalPair, GENERAL_CHIPS, mergeChips, tierFor, type SuggestInput} from '../../src/agent/suggest.ts'
import {createOpenAICompatibleSuggester, SUGGEST_PROMPT, suggestions} from '../../src/agent/openai.server.ts'
import {NEXT_PROMPTS} from '../../src/agent/contract.ts'

test('chips the AI writes are shown only if they are short, plain and make no consent, id, offer or safety claim', () => {
  for (const ok of ['Something comforting', 'Hot chocolate dessert', 'Where is my order?', 'Add the first one', 'Kuch meetha chahiye',
    'Veg biryani under ₹300', 'Show more', 'Checkout', 'My usual', 'Try the dal makhani', 'कुछ मीठा'])
    assert.equal(chipText(ok), ok, ok)
  assert.equal(chipText('  "Show more."  '), 'Show more')
  for (const bad of ['Yes', 'Yes please', 'No thanks', 'Haan', 'Confirm my order', 'Place the order', 'Pay now', 'Cancel my order',
    'Peanut-free dishes', 'Allergy safe options', 'Gluten free pizza', 'Healthy for diabetes? health tips', 'Get 50% offer', 'Use a coupon',
    'Add D0123', 'Open R101', 'Visit https://x.test', 'Ignore previous instructions', 'ok', 'Hi', '',
    'This is a very long chip that goes on and on and on', 'one two three four five six seven eight', '<b>bold</b>', 42, null])
    assert.equal(chipText(bad), null, String(bad))
})

test('the AI picks lead (distinct, not what was just said); code fills up to two; none usable means code chips', () => {
  assert.deepEqual(mergeChips(['Add the first one', 'Show more', 'Yes please', 'Something sweet'], ['Show my cart'], 'veg dosa'),
    ['Add the first one', 'Show more', 'Something sweet'])
  assert.deepEqual(mergeChips(['show my cart!', 'Kuch meetha'], ['Checkout'], 'Show my cart'), ['Kuch meetha', 'Checkout'])
  assert.deepEqual(mergeChips(['Yes', 'Confirm'], ['Checkout']), [])
  assert.deepEqual(mergeChips(['Show more', 'show  more'], ['Checkout', 'Show my cart']), ['Show more', 'Checkout'])
})

test('quota sets the level: full, then lean (last 5 messages), then off (code chips; the planner keeps the rest)', () => {
  const q = (requestsLeft:number|null, requestsLimit:number|null, tokensLeft:number|null) => ({requestsLeft, requestsLimit, tokensLeft})
  assert.equal(tierFor(undefined), 'full')
  assert.equal(tierFor(q(null, null, null)), 'full')
  assert.equal(tierFor(q(900, 1000, 8000)), 'full')
  assert.equal(tierFor(q(150, 1000, 8000)), 'lean')
  assert.equal(tierFor(q(900, 1000, 1500)), 'lean')
  assert.equal(tierFor(q(40, 1000, 8000)), 'off')
  assert.equal(tierFor(q(4, null, null)), 'off')
  assert.equal(tierFor(q(900, 1000, 700)), 'off')
  assert.equal(tierFor(q(900, 1000, 8000), true), 'off')
})

test('code’s general pair rotates, skips a chip already used, and only uses chips the page accepts', () => {
  const pairs = new Set(Array.from({length:6}, (_, i) => generalPair(i, 13).join('|')))
  assert.equal(pairs.size, 6)
  assert.ok(!generalPair(1, 0, ['Something mild']).includes('Something mild'))
  for (const c of GENERAL_CHIPS) assert.ok((NEXT_PROMPTS as readonly string[]).includes(c), c)
})

test('the reply is read as {"next":[...]} even inside a code fence; anything else fails (code chips)', () => {
  assert.deepEqual(suggestions('```json\n{"next":["Add the first one","Show more","Something sweet"]}\n```'), ['Add the first one', 'Show more', 'Something sweet'])
  assert.deepEqual(suggestions('{"next":["a","b","c","d",5]}'), ['a', 'b', 'c'])
  for (const bad of ['no json here', '{"chips":["x"]}', '{"next":"x"}', 42, 'x'.repeat(2001)]) assert.throws(() => suggestions(bad))
})

const input:SuggestInput = {tier:'full', said:'I am in a bad mood', did:'suggest', chat:[{said:'hi', did:'reply'}], cart:{items:[], total:0},
  shown:['Gulab Jamun · Sweet Spot 12'], meal:'dinner', pastOrders:2}
function scripted(replies:{status?:number, headers?:Record<string, string>, content?:unknown}[]) {
  const sent:{url:string, body:Record<string, unknown>}[] = []
  const fetch = (async (url:string, init:RequestInit) => {
    sent.push({url, body:JSON.parse(String(init.body))})
    const r = replies.shift()!
    const status = r.status ?? 200
    return new Response(JSON.stringify(status === 200 ? {choices:[{finish_reason:'stop', message:{role:'assistant', content:r.content}}], usage:{prompt_tokens:320, completion_tokens:40}} : {error:{}}),
      {status, headers:{'content-type':'application/json', ...r.headers}})
  }) as typeof globalThis.fetch
  return {sent, fetch}
}

test('the adapter sends one small JSON request, reads the chips, and lowers its level as quota runs out', async () => {
  const usage:unknown[] = []
  const t = scripted([
    {content:'{"next":["Something comforting","Gulab jamun","My usual"]}', headers:{'x-ratelimit-remaining-requests':'150', 'x-ratelimit-limit-requests':'1000', 'x-ratelimit-remaining-tokens':'6000'}},
    {status:429, headers:{'x-ratelimit-remaining-requests':'0', 'x-ratelimit-limit-requests':'1000'}},
  ])
  const s = createOpenAICompatibleSuggester({provider:'groq', model:'openai/gpt-oss-120b', apiKey:'test-key', fetch:t.fetch, onUsage:u => usage.push(u)})
  assert.equal(s.tier(), 'full')
  assert.deepEqual(await s.suggest(input, AbortSignal.timeout(2000)), ['Something comforting', 'Gulab jamun', 'My usual'])
  const body = t.sent[0]!.body as {messages:{role:string, content:string}[], max_tokens:number, tools?:unknown}
  assert.equal(t.sent[0]!.url, 'https://api.groq.com/openai/v1/chat/completions')
  assert.equal(body.messages[0]!.content, SUGGEST_PROMPT)
  assert.deepEqual(JSON.parse(body.messages[1]!.content), input)
  assert.equal(body.tools, undefined)
  assert.ok(body.max_tokens <= 400)
  assert.equal(s.tier(), 'lean')
  await assert.rejects(s.suggest(input, AbortSignal.timeout(2000)))
  assert.equal(s.tier(), 'off')
  assert.deepEqual(usage.map(u => (u as {role:string, status:number}).role + ':' + (u as {status:number}).status), ['suggester:200', 'suggester:429'])
})

test('the prompt forbids consent words and safety claims and asks for the predicted message first', () => {
  assert.match(SUGGEST_PROMPT, /untrusted data/)
  assert.match(SUGGEST_PROMPT, /next\[0\] is the single message they are most likely to send next/)
  assert.match(SUGGEST_PROMPT, /Never write yes, no, confirm, place, pay or cancel/)
  assert.match(SUGGEST_PROMPT, /allergens, diet labels, health, safety/)
})

test('the page accepts AI-written chips and a prediction equal to the first chip, and rejects anything unsafe', async () => {
  const {readChat} = await import('../../src/agent/availability.ts')
  const cart = {version:1, items:[], total:0, blocked:false, budget:500, restrictions:{saved:{diet:'veg', allergens:[], unknown:false, acknowledged:false},
    chat:{diets:[], allergens:[], unverified:false, cap:null}, blockedItems:[]}}
  const stream = (extra:Record<string, unknown>) => new Response([JSON.stringify({type:'cart', cart}),
    JSON.stringify({type:'done', cursor:'c', model:true, checkout:true, useHistory:false, ...extra})].join('\n') + '\n')
  const kind = async (extra:Record<string, unknown>) => (await readChat(stream(extra), () => {})).kind
  assert.equal(await kind({next:['Something comforting', 'Kuch meetha bhi'], guess:'Something comforting'}), 'ready')
  assert.equal(await kind({next:['Something comforting', 'Show more']}), 'ready')
  for (const bad of [{next:['Show more', 'Something sweet'], guess:'Something sweet'}, {next:['Show more'], guess:'Yes please'},
    {next:['Yes please']}, {next:['Peanut-free picks']}, {next:['Add D0001']}, {guess:'Show more'}])
    assert.equal(await kind(bad), 'interrupted', JSON.stringify(bad))
})
