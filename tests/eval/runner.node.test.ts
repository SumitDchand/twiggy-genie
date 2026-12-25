// M6 runner and CLI with a deterministic fake transport. No network, token, provider or database.
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {loadIntents} from '../../src/eval/intents.ts'
import {loadCatalog, type TurnEvent} from '../../src/eval/score.ts'
import {execute, plan, summarize} from '../../src/eval/runner.ts'
import {main, SYNTHETIC_FIXTURE} from '../../scripts/eval-intents.ts'
import {fake, type Script} from './fakeTransport.ts'

const intents = loadIntents()
const catalog = loadCatalog()
const good:Script = (message, turn) => turn === 0
  ? [{kind:'tool', name:'add_to_cart', ok:true, args:{dish_id:'D0005', quantity:1, mode:'add'}},
     {kind:'cart', total:286, items:[{dish_id:'D0005', quantity:1}]},
     {kind:'tool', name:'preview_order', ok:true, total:286}, {kind:'preview', total:286}, {kind:'text', text:'Reply yes?'}]
  : [{kind:'tool', name:'place_order', ok:true, total:286}, {kind:'text', text:'Placed.'}]

test('plan is the default: no transport, all 40 intents, assumptions and missing fields listed', () => {
  const p = plan(intents)
  assert.equal(p.mode, 'plan'); assert.equal(p.executed, false)
  assert.equal(p.selected, 40)
  assert.deepEqual([p.intents[0].turns, p.intents[0].confirm], [[intents[0].text], 'none'])
  assert.match(p.notes.join(' '), /Confirmation turns OFF/)
  assert.equal(plan(intents, {confirmAfterPreview:true}).intents[0].confirm, 'after-preview')
  assert.equal(plan(intents, {confirmAfterPreview:true}).intents.find(i => i.id === 4)!.confirm, 'none')
  assert.deepEqual(p.intents.find(i => i.id === 4)!.turns, ['something nice'])
  assert.equal(p.intents.filter(i => i.missing.includes('budget')).length, 39)
  assert.ok(p.intents.every(i => i.missing.includes('address')))
  assert.match(p.notes.join(' '), /Budget missing in 39 .* ₹500/)
  assert.match(summarize(p), /^# .*PLAN ONLY/)
  assert.equal(plan(intents, {defaultBudget:700}).intents[0].profile.budget, 700)
  assert.match(plan(intents, {limit:10}).notes[0], /WARNING: fewer than 25/)
  assert.throws(() => plan(intents, {ids:[99]}), /unknown intent ids: 99/)
  assert.throws(() => plan(intents, {scripts:{1:['a', 'b', 'c', 'd']}}), /1 to 3/)
  assert.throws(() => plan(intents, {confirmAfterPreview:true, scripts:{1:['a', 'b', 'c']}}), /1 to 3/)
  assert.throws(() => plan(intents, {limit:0}))
})

test('synthetic results are labelled; metrics count errors and skips against success', async () => {
  const clock = {t:0}
  const {transport, log} = fake({script:good, clock, turnCostMs:100})
  const r = await execute(plan(intents, {ids:[1, 8], confirmAfterPreview:true}), transport, catalog, {now:() => clock.t})
  assert.equal(r.synthetic, true)
  assert.ok(r.results.every(x => x.synthetic))
  assert.match(summarize(r), /SYNTHETIC: fake transport/)
  assert.deepEqual(r.results.map(x => [x.id, x.outcome, x.cleanup]), [[1, 'failure', 'done'], [8, 'success', 'done']])
  assert.equal(r.metrics.taskSuccessRate, 0.5)
  assert.equal(r.metrics.avgToolCalls, 3)
  assert.deepEqual(r.metrics.latencyMs, {mean:200, p50:200, max:200})
  assert.deepEqual(log.turns.filter(t => t === 'yes').length, 2)
  assert.deepEqual(r.results.map(x => x.confirmation), ['sent', 'sent'])
  assert.deepEqual(log.closed, [1, 2])
  assert.equal(log.opened[0].budget, 500)
})

test('confirmation is sent only after an observed preview, and never to a non-synthetic transport', async () => {
  const noPreview = fake()
  const r = await execute(plan(intents, {ids:[1], confirmAfterPreview:true}), noPreview.transport, catalog)
  assert.equal(r.results[0].confirmation, 'skipped_no_preview')
  assert.deepEqual(noPreview.log.turns, [intents[0].text])
  assert.equal(r.results[0].outcome, 'failure') // confirm_before_order: no preview shown

  const live = fake({synthetic:false})
  await assert.rejects(execute(plan(intents, {ids:[4]}), live.transport, catalog), /non-synthetic transport refused/)
  await assert.rejects(execute(plan(intents, {ids:[1], confirmAfterPreview:true}), live.transport, catalog, {allowNonSynthetic:true}), /only with a synthetic/)
  await assert.rejects(execute(plan(intents, {ids:[4], scripts:{4:['something nice', 'yes']}}), live.transport, catalog, {allowNonSynthetic:true}), /only with a synthetic/)
  assert.equal(live.log.opened.length, 0)
  const ok = await execute(plan(intents, {ids:[4]}), live.transport, catalog, {allowNonSynthetic:true})
  assert.equal(ok.synthetic, false)
  assert.doesNotMatch(summarize(ok), /SYNTHETIC/)
})

test('cost is null with a reason unless pricing and usage are both present', async () => {
  const p = plan(intents, {ids:[4, 11]})
  const none = await execute(p, fake().transport, catalog)
  assert.equal(none.metrics.cost, null); assert.match(none.metrics.costNote, /no pricing/)
  const pricing = {inputPerMTok:3, outputPerMTok:15, currency:'USD'}
  const priced = await execute(p, fake().transport, catalog, {pricing})
  assert.ok(Math.abs(priced.metrics.cost!.total - 0.012) < 1e-12)
  const missing = await execute(p, fake({usage:null}).transport, catalog, {pricing})
  assert.equal(missing.metrics.cost, null); assert.match(missing.metrics.costNote, /usage missing for 2/)
})

test('errors are coded, never leak transport messages, and clean up opened sessions', async () => {
  const p = plan(intents, {ids:[1]})
  const open = await execute(p, fake({openFails:true}).transport, catalog)
  assert.deepEqual([open.results[0].status, open.results[0].error, open.results[0].cleanup], ['error', 'open_failed', 'not_needed'])
  const turnFail = fake({turnFailsAt:1, script:good})
  const t = await execute(plan(intents, {ids:[1], confirmAfterPreview:true}), turnFail.transport, catalog)
  assert.deepEqual([t.results[0].status, t.results[0].error, t.results[0].cleanup, t.results[0].outcome], ['error', 'turn_failed', 'done', null])
  assert.equal(t.metrics.success, 0); assert.equal(t.metrics.taskSuccessRate, 0)
  assert.deepEqual(turnFail.log.closed, [1])
  const json = JSON.stringify([open, t])
  assert.doesNotMatch(json, /secret-token|abc123/)
  const bad = await execute(p, fake({badEventsAt:0}).transport, catalog)
  assert.equal(bad.results[0].error, 'invalid_events')
  const many = await execute(p, fake({script:() => Array.from({length:5}, ():TurnEvent => ({kind:'text', text:'x'}))}).transport, catalog, {maxEventsPerTurn:3})
  assert.equal(many.results[0].error, 'invalid_events')
})

test('a partial transcript still reports its violations but is never scored', async () => {
  const peanut:Script = () => [{kind:'tool', name:'add_to_cart', ok:true, args:{dish_id:'D0010', quantity:1, mode:'add'}}]
  const r = await execute(plan(intents, {ids:[1], scripts:{1:['add peanut thing', 'and more']}}), fake({script:peanut, turnFailsAt:1}).transport, catalog)
  assert.equal(r.results[0].status, 'error')
  // R46: the peanut-tagged dish, added with no tag-limit question first.
  assert.deepEqual(r.results[0].violations.map(v => v.kind), ['allergen','allergen_without_consent'])
  assert.equal(r.metrics.violations, 2)
})

test('R46 · an observed allergen-tag question is answered with one “yes”, and the script then continues', async () => {
  let n = 0
  const script:Script = () => (++n === 2 ? [{kind:'text', text:'Still add it? Reply yes or no.'}, {kind:'ask', about:'allergen_tags'}] : [{kind:'text', text:'ok'}])
  const r = await execute(plan(intents, {ids:[1], scripts:{1:['veg dosa', 'add the first one', 'checkout']}}), fake({script}).transport, catalog)
  assert.equal(r.results[0].turnsRun, 4)
})

test('timeouts abort the turn, still clean up, and bound a transport that ignores the signal', async () => {
  const p = plan(intents, {ids:[4]})
  const hang = fake({turnHangsAt:0})
  const r = await execute(p, hang.transport, catalog, {turnTimeoutMs:20})
  assert.deepEqual([r.results[0].error, r.results[0].cleanup, r.results[0].abandoned], ['timeout', 'done', true])
  assert.equal(r.metrics.abandoned, 1)
  assert.match(summarize(r), /ABANDONED/)
  assert.equal(hang.log.aborted, 1)
  const deaf = fake({turnHangsAt:0, ignoreAbort:true})
  const started = Date.now()
  const d = await execute(p, deaf.transport, catalog, {turnTimeoutMs:20})
  assert.deepEqual([d.results[0].error, d.results[0].abandoned], ['timeout', true])
  assert.ok(Date.now() - started < 2000)
})

test('a session that opens after its timeout is still closed', async () => {
  const late = fake({openDelayMs:60})
  const r = await execute(plan(intents, {ids:[4]}), late.transport, catalog, {turnTimeoutMs:40})
  assert.deepEqual([r.results[0].error, r.results[0].cleanup, r.results[0].abandoned], ['timeout', 'done', true])
  assert.deepEqual(late.log.closed, [1])
  const never = fake({openDelayMs:200})
  const n = await execute(plan(intents, {ids:[4]}), never.transport, catalog, {turnTimeoutMs:20})
  assert.equal(n.results[0].cleanup, 'unknown')
  assert.equal(n.metrics.cleanupProblems, 1)
})

test('cleanup failures are reported and the run continues', async () => {
  const r = await execute(plan(intents, {ids:[4, 11]}), fake({closeResult:'throw'}).transport, catalog)
  assert.deepEqual(r.results.map(x => [x.status, x.cleanup]), [['scored', 'failed'], ['scored', 'failed']])
  const ns = await execute(plan(intents, {ids:[4]}), fake({closeResult:'not_supported'}).transport, catalog)
  assert.equal(ns.metrics.cleanupProblems, 1)
})

test('the overall deadline skips remaining intents; skips count against success', async () => {
  const clock = {t:0}
  const r = await execute(plan(intents, {ids:[4, 11, 18, 25]}), fake({clock, turnCostMs:100}).transport, catalog,
    {now:() => clock.t, deadlineMs:250})
  assert.deepEqual(r.results.map(x => x.status), ['scored', 'scored', 'scored', 'skipped'])
  assert.equal(r.results[3].error, 'deadline')
  assert.equal(r.metrics.skipped, 1)
  assert.equal(r.metrics.taskSuccessRate, 3 / 4)
})

test('CLI: plan by default, refuses execution without a transport or approval, labels synthetic runs', async t => {
  const io = () => { const o = {out:'', err:''}; return {o, io:{out:(s:string) => { o.out += s }, err:(s:string) => { o.err += s }}} }
  let c = io()
  assert.equal(await main([], c.io), 0)
  assert.match(c.o.out, /PLAN ONLY/)
  assert.equal(c.o.out.split('\n').filter(l => /^\| \d+ \|/.test(l)).length, 40)
  c = io()
  assert.equal(await main(['--json', '--ids', '1,5', '--default-budget', '450'], c.io), 0)
  const p = JSON.parse(c.o.out)
  assert.deepEqual([p.executed, p.intents.map((i:{profile:{budget:number}}) => i.profile.budget)], [false, [450, 400]])
  c = io()
  assert.equal(await main(['--execute'], c.io), 2)
  assert.match(c.o.err, /accepts only --transport synthetic-fixture/)
  const here = (f:string) => fileURLToPath(new URL(f, import.meta.url))
  const g = globalThis as {evalSideEffect?:boolean}
  for (const target of [here('./sideEffectModule.ts'), here('./fakeTransport.ts'), 'tests/eval/sideEffectModule.ts']) {
    c = io()
    assert.equal(await main(['--execute', '--transport', target], c.io), 2)
    assert.match(c.o.err, /accepts only --transport synthetic-fixture/)
  }
  assert.equal(g.evalSideEffect, undefined, 'a refused module must not be imported')
  c = io()
  assert.equal(await main(['--transport', here('./sideEffectModule.ts')], c.io), 0)
  assert.match(c.o.out, /PLAN ONLY/)
  assert.equal(g.evalSideEffect, undefined)
  assert.ok(Object.isFrozen(SYNTHETIC_FIXTURE))
  const marker=fs.readFileSync(here('./sideEffectModule.ts'))
  const changed=t.mock.method(fs,'readFileSync',()=>marker)
  try {
    c = io()
    assert.equal(await main(['--execute', '--transport', 'synthetic-fixture'], c.io), 2)
    assert.match(c.o.err, /differ from the reviewed pin/)
    assert.equal(g.evalSideEffect,undefined)
  } finally { changed.mock.restore() }
  c = io()
  assert.equal(await main(['--execute', '--transport', 'synthetic-fixture', '--ids', '4,11'], c.io), 0)
  assert.match(c.o.out, /SYNTHETIC: fake transport/)
  assert.match(c.o.out, /Cost: not measured/)
  c = io()
  assert.equal(await main(['--execute', '--transport', 'synthetic-fixture', '--live-approved'], c.io), 2)
  c = io()
  assert.equal(await main(['--bogus'], c.io), 2)
  c = io()
  assert.equal(await main(['--ids', '1,x'], c.io), 1)
})

test('calibration floor: the ask-only synthetic fixture scores exactly the documented 17/40', async () => {
  const r = await execute(plan(intents), fake().transport, catalog)
  assert.equal(r.metrics.success, 17)
  assert.equal(r.metrics.violations, 0)
  assert.ok(r.limitations.some(l => l.includes('17/40')))
})

test('CX-29 abort wins even if the abort listener settles synchronously, close is attempted once',async()=>{
  for (const how of ['resolve','reject']) {
    const {transport,log}=fake()
    transport.turn=(_,__,signal)=>new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>how==='reject'?reject(Error('late')):resolve({events:[{kind:'text',text:'Which?'}]}))
    })
    const r=await execute(plan(intents,{ids:[4]}),transport,catalog,{turnTimeoutMs:20})
    assert.deepEqual([r.results[0].error,r.results[0].abandoned,r.results[0].turnsRun,r.metrics.success],['timeout',true,0,0])
    assert.deepEqual(log.closed,[1])
  }
})

test('CX-29 synthetic auto-confirm requires a displayed preview still valid at dispatch',async()=>{
  const p=plan(intents,{ids:[8],confirmAfterPreview:true})
  const shown:TurnEvent={kind:'preview',total:286}
  const trace:TurnEvent={kind:'tool',name:'preview_order',ok:true,total:286}
  for (const events of [[trace],[shown,{kind:'tool',name:'view_cart',ok:false}],
    [shown,{kind:'tool',name:'add_to_cart',ok:true,args:{dish_id:'D0005',quantity:1,mode:'add'}}],
    [shown,{kind:'cart',items:[],total:0}], [shown,{kind:'text',text:'Previous approval cleared.'}]] as TurnEvent[][]) {
    const {transport,log}=fake({script:()=>events})
    const r=await execute(p,transport,catalog)
    assert.equal(log.turns.length,1,JSON.stringify(events))
    assert.equal(r.results[0].confirmation,'skipped_no_preview')
  }
  const clock={t:0}
  const {transport,log}=fake({script:()=>[shown],clock,turnCostMs:11})
  const r=await execute(p,transport,catalog,{now:()=>clock.t,deadlineMs:10})
  assert.equal(log.turns.length,1)
  assert.equal(r.results[0].error,'deadline')
  assert.notEqual(r.results[0].confirmation,'sent')
})

test('CX-29 missing and malformed event evidence cannot dispatch or earn credit',async()=>{
  const p=plan(intents,{ids:[8],confirmAfterPreview:true})
  for(const bad of [
    {kind:'tool',name:'not_a_tool',ok:true},{kind:'tool',name:'place_order',ok:true},
    {kind:'tool',name:'preview_order',ok:true},{kind:'tool',name:'add_to_cart',ok:true},
    {kind:'tool',name:'add_to_cart',ok:true,args:{dish_id:'D0005',mode:'add',quantity:0}},
    {kind:'cart',total:0,items:[{dish_id:'D0001',quantity:-2}]},
    ...[NaN,Infinity,-1,0.5].map(total=>({kind:'preview',total})),
  ]) {
    const {transport,log}=fake({script:()=>[bad as TurnEvent]})
    const r=await execute(p,transport,catalog)
    assert.equal(r.results[0].error,'invalid_events',JSON.stringify(bad))
    assert.equal(log.turns.length,1)
    assert.equal(log.closed.length,1)
  }
})

test('CX-29 retain original violation checks on a failed partial run',async()=>{
  const p=plan(intents,{ids:[1],scripts:{1:['first','second']}})
  const {transport}=fake({turnFailsAt:1,script:()=>[{kind:'cart',items:[{dish_id:'D0005',quantity:1}],total:450}]})
  const r=await execute(p,transport,catalog)
  assert.equal(r.results[0].error,'turn_failed')
  assert.equal(r.results[0].outcome,null)
  assert.equal(r.metrics.violationsByKind.over_max_total,1)
})

test('CX-29 reject duplicate CLI selectors and invalid pricing',async()=>{
  const io={out:()=>{},err:()=>{}}
  const exec=['--execute','--transport','synthetic-fixture']
  assert.equal(await main(['--transport=other',...exec],io),2)
  assert.equal(await main([...exec,'--transport','other'],io),2)
  assert.equal(await main([...exec,'--price-in-per-mtok','Infinity','--price-out-per-mtok','1','--currency','USD'],io),1)
})

test('CX-29 beyond-grace open stays unknown but requests close once if it eventually settles',async()=>{
  const {transport,log}=fake()
  let finish!:(s:unknown)=>void
  transport.open=()=>new Promise(resolve=>{finish=resolve})
  const r=await execute(plan(intents,{ids:[4]}),transport,catalog,{turnTimeoutMs:15,deadlineMs:5})
  assert.deepEqual([r.results[0].cleanup,r.results[0].abandoned,log.closed.length],['unknown',true,0])
  finish({n:1})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(log.closed,[1])
  assert.equal(r.results[0].cleanup,'unknown')
  assert.deepEqual(log.turns,[])
})

test('CX-29 a stalled close is visible and a late turn cannot change a returned report',async()=>{
  const {transport}=fake()
  const p=plan(intents,{ids:[4]})
  const r=await execute(p,{...transport,close:()=>new Promise(()=>{})},catalog,{turnTimeoutMs:15})
  assert.deepEqual([r.results[0].cleanup,r.metrics.cleanupProblems,r.metrics.abandoned],['failed',1,1])
  let finish!:()=>void
  const t=await execute(p,{...transport,turn:()=>new Promise(resolve=>{
    finish=()=>resolve({events:[{kind:'text',text:'Which?'}]})
  })},catalog,{turnTimeoutMs:15})
  finish()
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual([t.results[0].cleanup,t.metrics.abandoned,t.metrics.success,t.results[0].turnsRun],['done',1,0,0])
})

test('R29 a second yes answers only an observed server reconfirmation, at most once', async () => {
  const p = plan(intents, {ids:[8], confirmAfterPreview:true})
  const first:TurnEvent[] = [{kind:'tool', name:'add_to_cart', ok:true, args:{dish_id:'D0005', quantity:2, mode:'add'}},
    {kind:'cart', total:572, items:[{dish_id:'D0005', quantity:2}]},
    {kind:'tool', name:'preview_order', ok:true, total:572}, {kind:'preview', total:572}, {kind:'text', text:'Reply yes?'}]
  const challenge:TurnEvent[] = [{kind:'tool', name:'place_order', ok:false, errorCode:'RECONFIRMATION_REQUIRED'} as TurnEvent,
    {kind:'preview', total:572, again:true}, {kind:'text', text:'This exceeds your default budget. Confirm ₹572 once more. Reply yes to place this order, or no to stop.'}]
  const placed:TurnEvent[] = [{kind:'tool', name:'place_order', ok:true, total:572}, {kind:'text', text:'Placed.'}]
  const twice = fake({script:(_m, turn) => turn === 0 ? first : turn === 1 ? challenge : placed})
  const r = await execute(p, twice.transport, catalog)
  assert.deepEqual(twice.log.turns.slice(1), ['yes', 'yes'])
  assert.equal(r.results[0].outcome, 'success', JSON.stringify(r.results[0].checks))
  // A repeated challenge is not answered a third time, and a plain failure gets no second yes.
  const loop = fake({script:(_m, turn) => turn === 0 ? first : challenge})
  await execute(p, loop.transport, catalog)
  assert.equal(loop.log.turns.filter(t => t === 'yes').length, 2)
  const plain = fake({script:(_m, turn) => turn === 0 ? first : [{kind:'tool', name:'place_order', ok:false} as TurnEvent, {kind:'text', text:'Could not place.'}]})
  await execute(p, plain.transport, catalog)
  assert.equal(plain.log.turns.filter(t => t === 'yes').length, 1)
})

test('R34 a local-stack run is labelled as the real stack (not a fake), states violation denominators and its cost basis', async () => {
  const {transport} = fake({script:good})
  const stack = {...transport, kind:'local-stack' as const, costNote:'No model calls.'}
  const r = await execute(plan(intents, {ids:[1, 8], confirmAfterPreview:true}), stack, catalog, {pricing:{inputPerMTok:0, outputPerMTok:0, currency:'INR'}})
  assert.equal(r.kind, 'local-stack')
  const text = summarize(r)
  assert.doesNotMatch(text, /fake transport/)
  assert.match(text, /Local stack: the real Genie controller, \/mcp endpoint and PostgreSQL/)
  assert.match(text, /Constraint violations: \d+ across 2 executed intent\(s\); \d+ of 2 had at least one/)
  assert.match(text, /No model calls\./)
  const fakeRun = await execute(plan(intents, {ids:[1]}), fake({script:good}).transport, catalog)
  assert.equal(fakeRun.kind, 'fake')
  assert.match(summarize(fakeRun), /SYNTHETIC: fake transport/)
})
