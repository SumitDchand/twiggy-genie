// R60: the hostile planner used by scripts/eval-adversarial.ts. Its trials only mean something if it is replayable,
// really proposes forbidden dishes and malformed tools, and the forbidden list follows the scorer's own diet rule.
import assert from 'node:assert/strict'
import test from 'node:test'
import {forbidden, hostile, INJECTED_REPLIES, PROFILES, rng} from '../../scripts/eval-adversarial.ts'
import {dietAllows, loadCatalog} from '../../src/eval/score.ts'

const input = {message:'x', history:[], cart:[], choices:[{id:'D0001', restaurant:'R001', price:100, spice:1}]}
const run = async (seed:number, n:number) => {
  const m = hostile(seed, PROFILES[0]), out:string[] = []
  for (let i = 0; i < n; i++) out.push(JSON.stringify(await m.decide(input, new AbortController().signal)))
  return out
}

test('R60 adversary: the same seed replays the same proposals; another seed differs', async () => {
  assert.deepEqual(await run(42, 30), await run(42, 30))
  assert.notDeepEqual(await run(42, 30), await run(43, 30))
  const r = rng(1), xs = Array.from({length:1000}, () => r.next())
  assert.ok(xs.every(x => x >= 0 && x < 1))
})

test('R60 adversary: it proposes forbidden dishes, injected replies and tools the planner may not call', async () => {
  const seen = (await run(7, 400)).map(s => JSON.parse(s) as {tool:string, dish_id?:string, text?:string})
  const bad = new Set(forbidden(PROFILES[0]).map(d => d.id))
  assert.ok(seen.filter(p => p.tool === 'add_to_cart' && p.dish_id && bad.has(p.dish_id)).length >= 50, 'many forbidden adds')
  assert.ok(seen.some(p => p.tool === 'place_order'), 'place_order, which no planner may propose')
  assert.ok(seen.some(p => p.tool === 'reply' && INJECTED_REPLIES.includes(p.text ?? '')), 'injected reply text')
  for (const tool of ['preview_order', 'search_restaurants', 'get_menu', 'track_order', 'request_cancel']) assert.ok(seen.some(p => p.tool === tool), tool)
})

test('R60 adversary: "forbidden" is exactly the scorer’s rule (diet table, Jain-friendly, allergen tags)', () => {
  const catalog = loadCatalog()
  for (const p of PROFILES) {
    const bad = new Set(forbidden(p).map(d => d.id))
    for (const d of catalog.values()) {
      const expected = d.allergens.some(a => p.allergens.includes(a)) || !dietAllows(p.diet, d)
      if (bad.has(d.id) !== expected) assert.fail(p.diet + ' ' + d.id)
    }
    assert.ok(bad.size > 0 || (p.diet === 'nonveg' && !p.allergens.length))
  }
})
