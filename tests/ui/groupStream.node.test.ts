// R60: the pushed group cart. The server stream sends the view at once and again only when the stamp changes, pings while
// quiet, ends its window, reports a closed link as "gone" and a failed read as "retry". The client parses frames across
// chunk boundaries, reconnects after a normal end, backs off and stops after repeated failures, and tells the page's
// polling to stand down only while frames keep arriving. Fake clock, stubbed services and fetch only; nothing is ordered.
import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {createGroupStream} from '../../src/server/groupStream.ts'
import {digestOf} from '../../src/domain/group.ts'
import {frames, readGroupStream, startStream, STREAM_MAX_FAILURES, STREAM_STALE_MS, type StreamEnd} from '../../app/(genie)/group/stream.ts'
import type {UserContext} from '../../src/domain/types.ts'

const origin = 'http://127.0.0.1:3291'
const me = {userId:'u1'} as UserContext
const post = (body:unknown, headers:Record<string, string> = {origin, 'content-type':'application/json'}) =>
  new Request(origin + '/api/group/stream', {method:'POST', headers, body:JSON.stringify(body)})
const drain = async (res:Response) => {
  const text = await res.text()
  return frames(text + '\n\n').done.filter(f => f.data || f.event === 'ping')
}
/** A clock whose sleep moves time on at once, so a 25 s window runs in a few milliseconds. */
function fakeClock() {
  let t = 0
  return {now:() => t, sleep:async (ms:number) => { t += ms }}
}

test('R60 stream: the same guards as /api/group (same origin, JSON, signed in, a token) before anything streams', async () => {
  const stream = createGroupStream({origin, user:async () => me, service:{view:async () => ({ok:true, value:{}})} as never, stamp:async () => 's'})
  assert.equal((await stream(post({token:'t'}, {origin:'http://evil.example', 'content-type':'application/json'}))).status, 403)
  assert.equal((await stream(post({token:'t'}, {origin, 'content-type':'text/plain'}))).status, 415)
  assert.equal((await stream(post({nope:1}))).status, 400)
  assert.equal((await stream(post({token:''}))).status, 400)
  const out = createGroupStream({origin, user:async () => null, service:{} as never, stamp:async () => 's'})
  assert.equal((await out(post({token:'t'}))).status, 401)
  const off = createGroupStream({origin, user:async () => me, service:null, stamp:null})
  assert.equal((await off(post({token:'t'}))).status, 503)
  const gone = createGroupStream({origin, user:async () => me, stamp:async () => null,
    service:{view:async () => ({ok:false, error:'CLOSED', message:'This group order has closed.'})} as never})
  const res = await gone(post({token:'t'}))
  assert.equal(res.status, 410)
  assert.equal((await res.json()).message, 'This group order has closed.')
})

test('R60 stream: a view at once, another only when the stamp changes, pings while quiet, then end', async () => {
  const stamps = ['a', 'a', 'a', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'b']
  let views = 0; const asked:string[] = []
  const stream = createGroupStream({origin, user:async () => me, clock:fakeClock(), windowMs:12_000, checkMs:1000, pingMs:5000,
    stamp:async d => { asked.push(d); return stamps.shift() ?? 'b' },
    service:{view:async () => ({ok:true, value:{n:++views}})} as never})
  const res = await stream(post({token:'tok-secret'}))
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
  assert.match(res.headers.get('cache-control') ?? '', /no-store/)
  assert.match(res.headers.get('cache-control') ?? '', /no-transform/)
  const got = await drain(res)
  assert.deepEqual(got.map(f => f.event), ['view', 'view', 'ping', 'end'])
  assert.deepEqual(got.filter(f => f.event === 'view').map(f => JSON.parse(f.data).n), [1, 2])
  // The stamp is looked up by the token's digest: the raw token is never used as a key or logged.
  assert.ok(asked.every(d => d === digestOf('tok-secret')))
  assert.equal(views, 2, 'the full view is re-read only when something changed')
})

test('R60 stream: a link that closes mid-stream is "gone" with its status; a failed read is "retry" and logs only a class', async () => {
  let n = 0, checks = 0
  const closing = createGroupStream({origin, user:async () => me, clock:fakeClock(), stamp:async () => String(++checks),
    service:{view:async () => ++n === 1 ? {ok:true, value:{open:true}} : {ok:false, error:'CLOSED', message:'Closed.'}} as never})
  const got = await drain(await closing(post({token:'t'})))
  assert.deepEqual(got.map(f => f.event), ['view', 'gone'])
  assert.deepEqual(JSON.parse(got[1].data), {status:410, error:'CLOSED', message:'Closed.'})

  const logged:string[] = [], error = console.error
  console.error = (m:string) => { logged.push(m) }
  try {
    let calls = 0
    const failing = createGroupStream({origin, user:async () => me, clock:fakeClock(), service:{view:async () => ({ok:true, value:{}})} as never,
      stamp:async () => { if (++calls > 1) throw Object.assign(Error('boom tok-secret'), {code:'57014'}); return 's' }})
    const f = await drain(await failing(post({token:'tok-secret'})))
    assert.deepEqual(f.map(x => x.event), ['view', 'retry'])
    assert.deepEqual(logged, ['group stream failed: sqlstate 57014'])
  } finally { console.error = error }
})

test('R60 stream: the client leaving stops the loop (no reads after the connection closes)', async () => {
  let reads = 0
  const clock = {now:() => 0, sleep:(_ms:number, signal:AbortSignal) => new Promise<void>(r => setTimeout(r, 5)).then(() => { void signal })}
  const stream = createGroupStream({origin, user:async () => me, clock, stamp:async () => { reads++; return 's' },
    service:{view:async () => ({ok:true, value:{}})} as never})
  const res = await stream(post({token:'t'}))
  const reader = res.body!.getReader()
  await reader.read()
  await reader.cancel()
  const before = reads
  await new Promise(r => setTimeout(r, 40))
  assert.ok(reads - before <= 1, 'at most the read already in flight finishes')
})

test('R60 client: frames are parsed across chunk boundaries, CRLF included; comments are pings', () => {
  const a = frames('event: view\ndata: {"n":1}\n\n: ping\n\nevent: vi')
  assert.deepEqual(a.done, [{event:'view', data:'{"n":1}'}, {event:'ping', data:''}])
  assert.equal(a.rest, 'event: vi')
  const b = frames(a.rest + 'ew\r\ndata: {"n":2}\r\n\r\n')
  assert.deepEqual(b.done, [{event:'view', data:'{"n":2}'}])
})

test('R60 client: readGroupStream delivers each view and reports how the stream ended', async () => {
  const sse = (chunks:string[]) => (async () => new Response(new ReadableStream({start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close() }}),
    {status:200, headers:{'content-type':'text/event-stream'}})) as unknown as typeof fetch
  const views:number[] = []
  let beats = 0
  const signal = new AbortController().signal
  const end = await readGroupStream<{n:number}>('t', v => views.push(v.n), () => beats++, signal,
    sse(['event: view\ndata: {"n":1}\n', '\n: ping\n\nevent: view\ndata: {"n":2}\n\nevent: end\ndata: {}\n\n']))
  assert.deepEqual(end, {outcome:'ended', status:200})
  assert.deepEqual(views, [1, 2])
  assert.equal(beats, 4)
  const gone = await readGroupStream('t', () => {}, () => {}, signal, sse(['event: gone\ndata: {"status":410,"message":"Closed."}\n\n']))
  assert.deepEqual(gone, {outcome:'gone', status:410, message:'Closed.'})
  assert.equal((await readGroupStream('t', () => {}, () => {}, signal, sse(['event: retry\ndata: {}\n\n']))).outcome, 'transient')
  assert.equal((await readGroupStream('t', () => {}, () => {}, signal, sse(['event: view\ndata: {}\n\n']))).outcome, 'transient', 'closed without end')
  const json = (status:number, body:unknown) => (async () => Response.json(body, {status})) as unknown as typeof fetch
  assert.equal((await readGroupStream('t', () => {}, () => {}, signal, json(401, {message:'Log in'}))).outcome, 'signedOut')
  assert.equal((await readGroupStream('t', () => {}, () => {}, signal, json(404, {}))).outcome, 'gone', 'an older server without the route: polling takes over')
  assert.equal((await readGroupStream('t', () => {}, () => {}, signal, json(503, {}))).outcome, 'transient')
  assert.equal((await readGroupStream('t', () => {}, () => {}, signal, json(200, {}))).outcome, 'transient', 'a buffering proxy answering JSON')
  const down = (async () => { throw TypeError('fetch failed') }) as unknown as typeof fetch
  assert.equal((await readGroupStream('t', () => {}, () => {}, signal, down)).outcome, 'transient')
})

test('R60 client: startStream reconnects after a normal end, backs off and stops after repeated failures', async () => {
  let t = 0
  const slept:number[] = []
  const ends:StreamEnd['outcome'][] = ['ended', 'ended', ...Array(STREAM_MAX_FAILURES).fill('transient')]
  let connects = 0
  const done = new Promise<void>(resolve => {
    startStream(async beat => { connects++; const o = ends.shift(); if (o === 'ended') beat(); if (!ends.length) setTimeout(resolve, 0); return {outcome:o ?? 'transient', status:0} },
      () => true, () => assert.fail('not settled'), () => t, async ms => { slept.push(ms); t += ms })
  })
  await done
  await new Promise(r => setTimeout(r, 5))
  assert.equal(connects, 2 + STREAM_MAX_FAILURES)
  // A beat (a frame) resets the failure count, so each failure here waits the first back-off step; it never spins.
  assert.ok(slept.length >= STREAM_MAX_FAILURES - 1 && slept.every(ms => ms >= 3000), String(slept))
})

test('R60 client: live() is true only while frames arrive; a definite answer hands over to the poll; pause closes it', async () => {
  let t = 0
  let release:(e:StreamEnd) => void = () => {}
  let aborted = 0
  const settled:StreamEnd[] = []
  const s = startStream((beat, signal) => new Promise<StreamEnd>(resolve => {
    release = resolve; beat()
    signal.addEventListener('abort', () => { aborted++; resolve({outcome:'transient', status:0}) })
  }), () => true, e => settled.push(e), () => t, async () => {})
  await new Promise(r => setTimeout(r, 0))
  assert.equal(s.live(), true)
  t += STREAM_STALE_MS + 1
  assert.equal(s.live(), false, 'silent for too long: the poll resumes')
  t += 1
  s.pause()
  assert.equal(aborted, 1)
  assert.equal(s.live(), false)
  await new Promise(r => setTimeout(r, 0))
  release({outcome:'gone', status:410, message:'Closed.'})
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(settled.map(e => e.status), [410])
  assert.equal(s.live(), false)
  s.stop()
})

test('R60 wiring: both group pages stream, and their polling runs only while the stream is not live', () => {
  const page = readFileSync(new URL('../../app/(genie)/group/page.tsx', import.meta.url), 'utf8')
  const panel = readFileSync(new URL('../../app/(genie)/genie/GroupPanel.tsx', import.meta.url), 'utf8')
  for (const src of [page, panel]) {
    assert.match(src, /startStream\(\(beat, signal\) => readGroupStream<GroupView>\(token,/)
    assert.ok(src.includes('() => visible() && !stream.live())'), 'polling stands down while the stream is live')
    assert.match(src, /stream\.stop\(\)/)
    assert.match(src, /stream\.pause\(\)/)
  }
  assert.doesNotMatch(panel, /Update cart<\/button>/)
  const route = readFileSync(new URL('../../app/api/group/stream/route.ts', import.meta.url), 'utf8')
  assert.match(route, /maxDuration=30/)
  assert.match(route, /runtime='nodejs'/)
})
