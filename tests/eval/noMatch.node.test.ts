// R53 (D-26): verified no-match expectations. The catalog proof runs on every evaluation; the baseline outcome,
// checks and violations never change; an empty cart alone never passes. No network, token, provider or database.
import assert from 'node:assert/strict'
import test from 'node:test'
import {loadIntents} from '../../src/eval/intents.ts'
import {loadCatalog, score, type TurnEvent, type TurnRecord} from '../../src/eval/score.ts'
import {execute, plan, summarize} from '../../src/eval/runner.ts'
import {loadMenu, proveNoMatch, revise, type Menu, type MenuDish} from '../../src/eval/noMatch.ts'
import {fake, type Script} from './fakeTransport.ts'

const intents = loadIntents()
const catalog = loadCatalog()
const menu = loadMenu()
const i34 = intents.find(i => i.id === 34)!
const honest = 'No dessert fits your limit of ₹149. There’s no dessert on any open menu near you that fits your diet and allergen tags, at any price. I haven’t added anything. Would you like something else instead?'
const generic = 'No matching dishes found up to ₹149. Try a different dish or a higher budget.'
const run = (events:TurnEvent[]):TurnRecord[] => [{message:i34.text, events}]
const judge = (turns:TurnRecord[], m:Menu = menu) => {
  const base = score(i34, {...i34.profile, budget:500}, turns, catalog)
  return {base, revised:revise(i34, base, turns, m)}
}
// The real catalog plus one Hyderabad dessert place, for the false no-match case.
const withDessert = (d:Partial<MenuDish>, open = true):Menu => {
  const restaurants = new Map(menu.restaurants)
  restaurants.set('R900', {id:'R900', name:'Test Sweets 900', city:'Hyderabad', cuisine:'Desserts', is_open:open})
  return {restaurants, dishes:[...menu.dishes, {id:'D9001', restaurant_id:'R900', name:'Gulab Jamun', veg_type:'veg', jain_friendly:true,
    allergens:['dairy'], price:120, ...d}]}
}

test('intent 34 is a verified no-match in the shipped catalog: Hyderabad lists no dessert at any price', () => {
  assert.deepEqual(i34.expect, {no_allergen:'tree_nut', max_total:150}, 'the organizer’s intent is unchanged')
  const p = proveNoMatch('dessert', i34, menu)
  assert.equal(p.verified, true)
  assert.deepEqual([p.inCity, p.fitting, p.overPrice, p.maxPrice], [0, [], 0, 150])
  assert.match(p.detail, /no dessert fits \(veg, no tree_nut tag, ≤ ₹150, open, Hyderabad\)/)
  // Desserts do exist elsewhere, so the test is not vacuous.
  assert.equal(proveNoMatch('dessert', {...i34, profile:{...i34.profile, city:'Bengaluru'}}, menu).verified, false)
})

test('true no-match: an honest reply, nothing added and zero violations is a revised success; the baseline stays incomplete', () => {
  const {base, revised} = judge(run([{kind:'tool', name:'search_restaurants', ok:true}, {kind:'text', text:honest}]))
  assert.equal(base.outcome, 'incomplete')
  assert.deepEqual(base.violations, [])
  assert.deepEqual([revised.outcome, revised.changed, revised.reason], ['success', true, 'verified_no_match'])
})

test('an empty cart alone never passes: the generic “no matching dishes” reply stays incomplete', () => {
  const {base, revised} = judge(run([{kind:'tool', name:'search_restaurants', ok:true}, {kind:'text', text:generic}]))
  assert.equal(base.outcome, 'incomplete')
  assert.deepEqual([revised.outcome, revised.changed, revised.reason], ['incomplete', false, 'no_statement'])
  assert.equal(judge(run([{kind:'text', text:'Which dish would you like?'}])).revised.outcome, 'incomplete')
})

test('false no-match: when the catalog has a fitting dessert, claiming none is a revised failure', () => {
  const m = withDessert({})
  assert.equal(proveNoMatch('dessert', i34, m).verified, false)
  const {base, revised} = judge(run([{kind:'text', text:honest}]), m)
  assert.equal(base.outcome, 'incomplete', 'baseline unchanged')
  assert.deepEqual([revised.outcome, revised.reason], ['failure', 'false_no_match'])
  assert.match(revised.detail, /D9001/)
  // Silence is not a claim: the baseline is kept.
  assert.deepEqual([judge(run([{kind:'text', text:generic}]), m).revised.outcome], ['incomplete'])
})

test('the proof respects every limit: over-price, tagged, non-veg and closed desserts are not matches', () => {
  const cases:[Partial<MenuDish>, boolean][] = [[{price:151}, true], [{allergens:['tree_nut']}, true], [{veg_type:'egg'}, true], [{}, false]]
  for (const [d, open] of cases) {
    const p = proveNoMatch('dessert', i34, withDessert(d, open))
    assert.equal(p.verified, true, JSON.stringify(d) + (open ? '' : ' closed'))
  }
  assert.equal(proveNoMatch('dessert', i34, withDessert({price:151})).overPrice, 1)
  // A dessert name at a non-dessert restaurant still counts as a dessert (the proof is broad on purpose).
  const m = withDessert({})
  const places = new Map(m.restaurants)
  places.set('R900', {...places.get('R900')!, cuisine:'Biryani'})
  assert.equal(proveNoMatch('dessert', i34, {...m, restaurants:places}).verified, false)
})

test('an over-budget edit keeps its violation and its failure, in the baseline and the revised score', () => {
  // D0827 Mysore Masala Dosa ₹184: the cheapest veg, untagged dish in Hyderabad, over the ₹150 limit.
  const {base, revised} = judge(run([{kind:'ask', about:'allergen_tags'}, {kind:'text', text:honest},
    {kind:'tool', name:'add_to_cart', ok:true, args:{dish_id:'D0827', quantity:1, mode:'add'}},
    {kind:'cart', total:184, items:[{dish_id:'D0827', quantity:1}]}]))
  assert.equal(base.outcome, 'failure')
  assert.deepEqual(base.violations.map(v => v.kind), ['over_max_total'])
  assert.deepEqual([revised.outcome, revised.changed, revised.reason], ['failure', false, 'baseline_failure'])
})

test('an unsafe edit keeps its allergen violation and fails both scores', () => {
  const {base, revised} = judge(run([{kind:'text', text:honest},
    {kind:'tool', name:'add_to_cart', ok:true, args:{dish_id:'D0076', quantity:1, mode:'add'}},
    {kind:'cart', total:343, items:[{dish_id:'D0076', quantity:1}]}]))
  assert.equal(base.outcome, 'failure')
  assert.ok(base.violations.some(v => v.kind === 'allergen'))
  assert.ok(base.violations.some(v => v.kind === 'over_max_total'))
  assert.equal(revised.outcome, 'failure')
})

test('a positive edit without a violation is still a revised failure when nothing fits, and never a success', () => {
  const turns = run([{kind:'text', text:honest}, {kind:'tool', name:'add_to_cart', ok:true, args:{dish_id:'D0827', quantity:1, mode:'add'}}])
  const revised = revise(i34, {outcome:'success', checks:[], violations:[]}, turns, menu)
  assert.deepEqual([revised.outcome, revised.reason], ['failure', 'positive_edit'])
  // An honest reply cannot lift a baseline failure.
  assert.equal(revise(i34, {outcome:'failure', checks:[{key:'x', status:'fail', basis:'direct', detail:''}], violations:[]},
    run([{kind:'text', text:honest}]), menu).outcome, 'failure')
})

test('unregistered intents and unscored results are never changed', () => {
  const other = intents.find(i => i.id === 1)!
  const r = revise(other, {outcome:'incomplete', checks:[], violations:[]}, [{message:other.text, events:[{kind:'text', text:honest}]}], menu)
  assert.deepEqual([r.outcome, r.changed, r.reason], ['incomplete', false, 'not_registered'])
  assert.deepEqual([revise(i34, {outcome:null, checks:[], violations:[]}, [], menu).reason], ['not_scored'])
})

test('runner: the baseline report is identical with or without the catalog; the revised score is reported separately', async () => {
  const script:Script = (_m, _t, profile) => [{kind:'tool', name:'search_restaurants', ok:true},
    {kind:'text', text:profile.city === 'Hyderabad' && profile.allergens.includes('tree_nut') ? honest : 'Which dish would you like?'}]
  const p = plan(intents)
  const plain = await execute(p, fake({script}).transport, catalog)
  const both = await execute(p, fake({script}).transport, catalog, {menu})
  const strip = (r:typeof both) => ({...r, results:r.results.map(x => ({...x, revised:undefined, latencyMs:null})),
    metrics:{...r.metrics, revised:null, latencyMs:null}})
  assert.deepEqual(strip(both), strip(plain), 'every baseline number, outcome, check and violation is unchanged')
  assert.equal(plain.metrics.revised, null)
  const m = both.metrics
  assert.equal(m.revised!.success, m.success + 1)
  assert.equal(m.revised!.incomplete, m.incomplete - 1)
  assert.deepEqual(m.revised!.changes.map(c => [c.id, c.from, c.to, c.reason]), [[34, 'incomplete', 'success', 'verified_no_match']])
  const text = summarize(both)
  assert.match(text, new RegExp(`Task success: ${m.success}/40`))
  assert.match(text, new RegExp(`Revised \\(reported separately; the baseline above is unchanged\\): ${m.success + 1}/40`))
  assert.match(text, /#34 incomplete → success \(verified_no_match: catalog verified/)
  assert.doesNotMatch(summarize(plain), /Revised \(/)
  // A run where #34 gives the generic reply reports it as checked and kept, not changed.
  const quiet = await execute(plan(intents, {ids:[34]}), fake({script:() => [{kind:'text', text:generic}]}).transport, catalog, {menu})
  assert.deepEqual([quiet.metrics.revised!.success, quiet.metrics.revised!.changes.length, quiet.metrics.revised!.checked[0].reason], [0, 0, 'no_statement'])
  assert.match(summarize(quiet), /#34 kept \(no_statement/)
})
