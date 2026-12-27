// R59: the group pages under transient failures. A busy server (503), a proxy's 502/504 page, a dropped connection or
// a timed-out read keeps the last good view (marked as reconnecting) and backs off; only a definite answer (signed out,
// link closed or invalid) replaces it. Reads never overlap. Fake timers and stubbed fetch only; nothing is ordered.
import assert from 'node:assert/strict'
import test from 'node:test'
import {groupPageStep, GROUP_POLL_MS, pollDelay, pollOutcome, POLL_BACKOFF_MAX_MS, startPolling, staleText, type PollOutcome} from '../../app/(genie)/group/live.ts'
import {groupCall} from '../../app/(genie)/group/link.ts'
import {createGroupRoute, failureClass} from '../../src/server/groupRoute.ts'
import type {UserContext} from '../../src/domain/types.ts'

test('R59 group reads: which answers are definite and which are transient', () => {
  assert.equal(pollOutcome(200), 'ok')
  assert.equal(pollOutcome(401), 'signedOut')
  for (const s of [400, 403, 404, 410, 415, 422]) assert.equal(pollOutcome(s), 'gone', String(s))
  for (const s of [0, 408, 429, 500, 502, 503, 504]) assert.equal(pollOutcome(s), 'transient', String(s))
})

test('R59 the /group page keeps its view through transient failures and recovers by itself (no reload)', () => {
  // The reported sequence: good view, then 503 "aren't available" a few times between good reads.
  const statuses = [200, 503, 200, 503, 503, 0, 504, 200, 200]
  let hasView = false
  const steps = statuses.map(st => { const step = groupPageStep(hasView, pollOutcome(st)); if (step === 'show') hasView = true; return step })
  assert.deepEqual(steps, ['show', 'keep', 'show', 'keep', 'keep', 'keep', 'keep', 'show', 'show'])
  assert.ok(!steps.includes('gone'), 'a transient failure never shows the unavailable panel over a group view')
  // Before any good read: a "retrying" panel, still polling; a definite answer still replaces everything.
  assert.equal(groupPageStep(false, 'transient'), 'retrying')
  assert.equal(groupPageStep(true, pollOutcome(410)), 'gone')
  assert.equal(groupPageStep(true, pollOutcome(401)), 'signedOut')
})

test('R59 backoff after failed reads: 3, 3, 6, 12, then at most 20 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(pollDelay), [3000, 3000, 6000, 12000, 20000, 20000, 20000])
  assert.equal(POLL_BACKOFF_MAX_MS, 20000)
  assert.equal(GROUP_POLL_MS, 3000)
  const line = staleText(Date.UTC(2026, 11, 27, 7, 38, 7), 1)
  assert.match(line, /^Reconnecting… showing the group order as of .+\. Nothing you see here was changed\.$/)
  assert.match(staleText(0, 3), /^Still reconnecting…/)
})

/** A clock and interval that only move when the test says so. */
function fakeTimers() {
  let t = 0, f:(() => void)|null = null
  return {timers:{every:(g:() => void) => { f = g; return 1 }, cancel:() => { f = null }, now:() => t},
    advance:async (ms:number) => { for (let left = ms; left > 0; left -= GROUP_POLL_MS) { t += Math.min(GROUP_POLL_MS, left); f?.(); await settle() } },
    get stopped() { return f === null }}
}
const settle = () => new Promise(r => setImmediate(r))
function deferredReads() {
  const calls:((o:PollOutcome) => void)[] = []
  const read = () => new Promise<PollOutcome>(r => { calls.push(r) })
  return {read, calls, async answer(o:PollOutcome) { calls.at(-1)!(o); await settle() }}
}

test('R59 polling: a slow read is never overlapped by the next one (slow connection or busy server)', async () => {
  const clock = fakeTimers(), reads = deferredReads()
  const p = startPolling(reads.read, () => true, clock.timers)
  assert.equal(reads.calls.length, 1, 'reads at once')
  await clock.advance(12_000) // four poll ticks while the first read is still waiting
  assert.equal(reads.calls.length, 1, 'no second read while one is in flight')
  void p.now(); await settle()
  assert.equal(reads.calls.length, 1, 'coming back to the tab does not overlap it either')
  await reads.answer('ok')
  await clock.advance(GROUP_POLL_MS)
  assert.equal(reads.calls.length, 2, 'the next read follows once the first has answered')
  p.stop()
})

test('R59 polling: transient failures back off, then recover to every 3 s; a thrown read counts as transient', async () => {
  const clock = fakeTimers()
  const plan:PollOutcome[] = ['transient', 'transient', 'transient', 'ok', 'ok']
  const at:number[] = []
  let throwOnce = true
  const p = startPolling(async () => {
    at.push(clock.timers.now())
    if (throwOnce) { throwOnce = false; throw new Error('network') }
    return plan.shift() ?? 'ok'
  }, () => true, clock.timers)
  await settle()
  await clock.advance(60_000)
  const gaps = at.slice(1).map((v, i) => v - at[i])
  // failures 1 → 3 s, 2 → 6 s, 3 → 12 s, 4 → 20 s; then ok → back to 3 s.
  assert.deepEqual(gaps.slice(0, 6), [3000, 6000, 12000, 21000, 3000, 3000], JSON.stringify(gaps))
  assert.equal(p.failures(), 0)
  p.stop()
})

test('R59 polling: nothing is read while the tab is hidden; coming back reads at once, even during backoff', async () => {
  const clock = fakeTimers()
  let visible = false, reads = 0, next:PollOutcome = 'transient'
  const p = startPolling(async () => { reads++; return next }, () => visible, clock.timers)
  await clock.advance(30_000)
  assert.equal(reads, 0)
  visible = true
  await p.now(); await p.now()
  assert.equal(reads, 2, 'now() skips the backoff wait but not the in-flight guard')
  next = 'ok'
  p.stop()
  assert.ok(clock.stopped)
  await clock.advance(9_000)
  assert.equal(reads, 2, 'stopped polling reads nothing more')
})

test('R59 groupCall: busy server, proxy error page, dropped connection and timeout all come back as transient', async () => {
  const real = globalThis.fetch
  const answer = (f:typeof fetch) => { globalThis.fetch = f }
  try {
    answer(async () => Response.json({error:'UNAVAILABLE', message:'Group orders aren’t available right now.'}, {status:503}))
    let r = await groupCall({action:'view', token:'t'}, 50)
    assert.equal(r.status, 503); assert.equal(pollOutcome(r.status), 'transient')
    answer(async () => new Response('<html>504 Gateway Timeout</html>', {status:504, headers:{'content-type':'text/html'}}))
    r = await groupCall({action:'view', token:'t'}, 50)
    assert.equal(r.status, 504); assert.equal(r.data.error, 'UNAVAILABLE'); assert.equal(pollOutcome(r.status), 'transient')
    answer(async () => { throw new TypeError('Failed to fetch') })
    r = await groupCall({action:'view', token:'t'}, 50)
    assert.equal(r.status, 0); assert.equal(pollOutcome(r.status), 'transient')
    let aborted = false
    answer((_u, init) => new Promise((_ok, fail) => init!.signal!.addEventListener('abort', () => { aborted = true; fail(init!.signal!.reason) })))
    r = await groupCall({action:'view', token:'t'}, 30)
    assert.ok(aborted, 'a read that takes too long is abandoned'); assert.equal(r.status, 0)
    let signal:AbortSignal|null|undefined = null
    answer(async (_u, init) => { signal = init?.signal; return Response.json({ok:true}) })
    await groupCall({action:'add', dish_id:'D0001', token:'t'})
    assert.equal(signal, undefined, 'writes get no client timeout: a late add may still land')
  } finally { globalThis.fetch = real }
})

test('R59 group route: a database failure is still a 503 that changes nothing, logged as a class only', async () => {
  const origin = 'http://g.test'
  const logged:string[] = []
  const error = console.error
  console.error = (...a:unknown[]) => { logged.push(a.map(String).join(' ')) }
  try {
    const me = {userId:'user-secret-id'} as UserContext
    for (const [thrown, cls] of [[Error('timeout exceeded when trying to connect'), 'pool wait timeout'],
      [Object.assign(Error('canceling statement due to statement timeout'), {code:'57014'}), 'sqlstate 57014'],
      [Error('Query read timeout'), 'timeout'], [Error('boom D0001 token'), 'error']] as const) {
      const route = createGroupRoute({origin, user:async () => me, service:{view:async () => { throw thrown }} as never})
      const res = await route(new Request(origin + '/api/group', {method:'POST', headers:{origin, 'content-type':'application/json'},
        body:JSON.stringify({action:'view', token:'tok-secret'})}))
      assert.equal(res.status, 503)
      assert.deepEqual(await res.json(), {error:'UNAVAILABLE', message:'Group orders aren’t available right now.'})
      assert.equal(logged.at(-1), 'group view failed: ' + cls)
      assert.equal(failureClass(thrown), cls)
    }
    const odd = createGroupRoute({origin, user:async () => me, service:{} as never})
    await odd(new Request(origin + '/api/group', {method:'POST', headers:{origin, 'content-type':'application/json'}, body:JSON.stringify({action:'view\nFAKE log line'})}))
    assert.ok(!logged.some(l => /secret|tok-|D0001|FAKE|\n/.test(l)), logged.join(' | '))
  } finally { console.error = error }
})

test('R59 polling keeps its 3 s rhythm when each read takes a second (the wait counts from the start of a read)', async () => {
  let t = 0
  const h:{f:(() => void)|null} = {f:null}
  const timers = {every:(g:() => void) => { h.f = g; return 1 }, cancel:() => { h.f = null }, now:() => t}
  const at:number[] = []
  const p = startPolling(async () => { at.push(t); t += 1000; return 'ok' }, () => true, timers)
  await settle()
  for (let tick = 1; tick <= 4; tick++) { t = tick * GROUP_POLL_MS; h.f?.(); await settle() }
  assert.deepEqual(at, [0, 3000, 6000, 9000, 12000])
  p.stop()
})
