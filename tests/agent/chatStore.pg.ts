/**
 * Chat-session memory on REAL PostgreSQL. Each case runs in a fresh disposable schema (tg_test_<uuid>, dropped
 * afterwards) inside the loopback twiggy_test database only. Synthetic users, sessions, tools and model.
 * Not in the offline glob:
 *   TEST_DATABASE_URL=postgresql://…@127.0.0.1:…/twiggy_test node --test --test-timeout=120000 tests/agent/chatStore.pg.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {openPool} from '../../src/db/pool.ts'
import {decodeState, encodeState, postgresChatStore, type ChatNext} from '../../src/agent/chatStore.ts'
import {createChat} from '../../src/agent/chat.ts'
import {newConversation} from '../../src/agent/genie.ts'
import type {Event} from '../../src/agent/contract.ts'
import {fixture, now as T0, preview} from './fixture.ts'

const read = (p:string) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8')
const skip = process.env.TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL not set (needs loopback twiggy_test)'
const A = 'a'.repeat(64), B = 'b'.repeat(64)

function testUrl() {
  const u = new URL(process.env.TEST_DATABASE_URL!)
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || u.hostname !== '127.0.0.1' || u.pathname !== '/twiggy_test' || u.search || u.hash)
    throw new Error('Only loopback twiggy_test is allowed')
  return process.env.TEST_DATABASE_URL!
}
async function isolated(run:(pool:ReturnType<typeof openPool>) => Promise<void>) {
  const url = testUrl()
  const schema = 'tg_test_' + randomUUID().replaceAll('-', '')
  const admin = openPool(url)
  try {
    assert.equal((await admin.query('SELECT current_database() AS name')).rows[0].name, 'twiggy_test')
    await admin.query('CREATE SCHEMA ' + schema)
    const pool = openPool(url, schema)
    try {
      await pool.query(read('src/db/schema.sql'))
      await pool.query(read('src/db/accounts.sql'))
      await pool.query(read('src/db/chat.sql'))
      const profile = {userId:'u1', diet:'veg', allergens:[], unrecognizedAllergens:[], city:'Bengaluru', budget:2000,
        profileVersion:1, address:{label:'Synthetic street', lat:12.97, lng:77.59, source:'city-centroid'}}
      await pool.query('INSERT INTO tg_users (id, profile) VALUES ($1, $2::jsonb)', ['u1', JSON.stringify(profile)])
      for (const d of [A, B]) await pool.query("INSERT INTO tg_sessions (digest, user_id, expires_at) VALUES ($1, 'u1', now() + interval '1 day')", [d])
      await run(pool)
    } finally {
      await pool.end()
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    }
  } finally { await admin.end() }
}
const row = (over:Partial<ChatNext> = {}):ChatNext =>
  ({state:newConversation(), cursor:'', profileVersion:1, expires:T0 + 3_600_000, busyUntil:null, ...over})

test('PGC-01 state round-trips (Sets included); create is once-only', {skip}, () => isolated(async pool => {
  const store = postgresChatStore(pool)
  const s = newConversation()
  s.limits.allergens.add('peanut'); s.tastes.dislikes.add('okra'); s.history.push({message:'hi', action:'clarify'})
  assert.equal(await store.write(A, null, row({state:s, cursor:'c0'}), {now:T0, idle:true}), 1)
  assert.equal(await store.write(A, null, row(), {now:T0, idle:true}), null, 'a live row cannot be re-created')
  const got = (await store.load(A, T0))!
  assert.equal(got.version, 1)
  assert.deepEqual([...got.state.limits.allergens], ['peanut'])
  assert.deepEqual([...got.state.tastes.dislikes], ['okra'])
  assert.deepEqual(got.state.history, [{message:'hi', action:'clarify'}])
}))

test('PGC-02 concurrent compare-and-set: exactly one of 20 racing writers wins', {skip}, () => isolated(async pool => {
  const store = postgresChatStore(pool)
  const creates = await Promise.all(Array.from({length:10}, () => postgresChatStore(pool).write(B, null, row(), {now:T0, idle:true})))
  assert.equal(creates.filter(v => v === 1).length, 1)
  assert.equal(creates.filter(v => v === null).length, 9)
  await store.write(A, null, row(), {now:T0, idle:true})
  const results = await Promise.all(Array.from({length:20}, (_, i) =>
    postgresChatStore(pool).write(A, 1, row({cursor:'c' + i, busyUntil:T0 + 60000}), {now:T0, idle:true})))
  assert.deepEqual(results.filter(v => v !== null), [2])
  assert.equal((await store.load(A, T0))!.version, 2)
}))

test('PGC-03 a lease blocks other claims until it expires; a stale holder cannot overwrite', {skip}, () => isolated(async pool => {
  const store = postgresChatStore(pool)
  await store.write(A, null, row(), {now:T0, idle:true})
  const v = await store.write(A, 1, row({busyUntil:T0 + 60000}), {now:T0, idle:true}) as number
  assert.equal(await store.write(A, v, row(), {now:T0 + 1000, idle:true}), null, 'busy: idle claim refused')
  const stolen = await store.write(A, v, row({busyUntil:T0 + 130000}), {now:T0 + 61000, idle:true}) as number
  assert.equal(stolen, v + 1, 'expired lease can be claimed')
  assert.equal(await store.write(A, v, row({cursor:randomUUID()}), {now:T0 + 62000, idle:false}), null, 'old holder release refused')
  assert.equal(await store.write(A, stolen, row({cursor:randomUUID()}), {now:T0 + 62000, idle:false}), stolen + 1, 'current holder releases')
}))

test('PGC-04 expiry, sweep, revoked sessions and cascade', {skip}, () => isolated(async pool => {
  const store = postgresChatStore(pool, {sweepEveryMs:0})
  await store.write(A, null, row({expires:T0 + 1000}), {now:T0, idle:true})
  await store.write(B, null, row(), {now:T0, idle:true})
  assert.equal(await store.load(A, T0 + 1000), undefined, 'expired reads as absent')
  assert.equal(await store.write(A, null, row(), {now:T0 + 1000, idle:true}), 2, 'an expired idle row is replaced fresh')
  await pool.query('UPDATE tg_chat_sessions SET expires_ms=$1 WHERE session_digest=$2', [T0 + 1000, A])
  await pool.query('UPDATE tg_sessions SET revoked_at=now() WHERE digest=$1', [B])
  await store.sweep(T0 + 2000)
  assert.equal(Number((await pool.query('SELECT count(*) FROM tg_chat_sessions')).rows[0].count), 0, 'expired and logged-out rows deleted')
  await store.write(A, null, row(), {now:T0 + 3000, idle:true})
  await pool.query('DELETE FROM tg_sessions WHERE digest=$1', [A])
  assert.equal(Number((await pool.query('SELECT count(*) FROM tg_chat_sessions')).rows[0].count), 0, 'cascade on session delete')
}))

test('PGC-05 corrupt or unknown stored state decodes to a fresh conversation with no approval; cap returns full', {skip}, () => isolated(async pool => {
  const store = postgresChatStore(pool, {cap:1})
  await store.write(A, null, row(), {now:T0, idle:true})
  await pool.query(`UPDATE tg_chat_sessions SET state='{"pending":{"kind":"place","confirmation":"x"},"history":"bad"}'::jsonb`)
  const got = (await store.load(A, T0))!
  assert.equal(got.state.pending, undefined)
  assert.deepEqual(got.state.history, [])
  assert.equal(await store.write(B, null, row(), {now:T0, idle:true}), 'full')
  assert.equal(decodeState(encodeState(newConversation())).limits.allergens instanceof Set, true)
}))

// Two route "instances" with separate process memory and one shared database: the Vercel scenario.
function instances(pool:ReturnType<typeof openPool>) {
  const f = fixture(1)
  const clock = {t:T0}
  const origin = 'http://127.0.0.1:3000'
  const make = () => createChat({origin, model:f.model, now:() => clock.t, store:postgresChatStore(pool),
    async session() { return {key:A, expires:T0 + 3_600_000, profileVersion:f.stats.profile, async open() { return {...f.tools, async close() {}} }} }})
  const [one, two] = [make(), make()]
  const post = (via:ReturnType<typeof make>, message = '', cursor = '') => via(new Request(origin + '/api/chat', {method:'POST',
    headers:{origin, 'content-type':'application/x-www-form-urlencoded'}, body:new URLSearchParams({message, cursor}).toString()}))
  return {f, clock, one, two, post}
}
async function rows(r:Response) {
  assert.equal(r.status, 200)
  const list:Event[] = (await r.text()).trim().split('\n').map(s => JSON.parse(s))
  const done = list.at(-1)
  return {list, cursor:done?.type === 'done' ? done.cursor : ''}
}

test('PGC-06 a preview on one instance is approved on another; placed exactly once', {skip}, () => isolated(async pool => {
  const {f, one, two, post} = instances(pool)
  const sync = await rows(await post(one))
  f.queue.push(preview)
  const offer = await rows(await post(two, 'checkout', sync.cursor))
  assert.ok(offer.list.some(e => e.type === 'preview'))
  const done = await rows(await post(one, 'yes', offer.cursor))
  assert.ok(done.list.some(e => e.type === 'text' && /placed/.test(e.text)))
  assert.equal(f.stats.placed, 1)
}))

test('PGC-07 concurrent yes on two instances with the same cursor: one 200, one 409, one order', {skip}, () => isolated(async pool => {
  const {f, one, two, post} = instances(pool)
  const sync = await rows(await post(one))
  f.queue.push(preview)
  const offer = await rows(await post(one, 'checkout', sync.cursor))
  const replies = await Promise.all([post(one, 'yes', offer.cursor), post(two, 'yes', offer.cursor)])
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409])
  await rows(replies.find(r => r.ok)!)
  assert.equal(f.stats.placed, 1)
}))

test('PGC-08 an instance that dies mid-turn leaves no usable approval; the lease frees the session', {skip}, () => isolated(async pool => {
  const {f, clock, one, two, post} = instances(pool)
  const sync = await rows(await post(one))
  f.queue.push(preview)
  const offer = await rows(await post(one, 'checkout', sync.cursor))
  // Instance one claims the "yes" turn, then hangs forever (crash or freeze before placing).
  const open = f.tools
  let hang!:() => void
  const stuck = createChat({origin:'http://127.0.0.1:3000', model:f.model, now:() => clock.t, store:postgresChatStore(pool),
    async session() { return {key:A, expires:T0 + 3_600_000, profileVersion:f.stats.profile,
      open:() => new Promise(resolve => { hang = () => resolve({...open, async close() {}}) })} }})
  const pending = stuck(new Request('http://127.0.0.1:3000/api/chat', {method:'POST', headers:{origin:'http://127.0.0.1:3000',
    'content-type':'application/x-www-form-urlencoded'}, body:new URLSearchParams({message:'yes', cursor:offer.cursor}).toString()}))
  const claimed = await pending
  assert.equal(claimed.status, 200)
  const stored = await pool.query('SELECT state FROM tg_chat_sessions')
  assert.equal(stored.rows[0].state.pending, undefined, 'approval burned at claim time')
  assert.equal((await post(two)).status, 409, 'lease held')
  clock.t += 61_000
  const after = await rows(await post(two))
  assert.equal((await post(two, 'yes', after.cursor)).status, 200)
  assert.equal(f.stats.placed, 0, 'no placement from the lost approval')
  // If the frozen instance wakes, it may still complete the user's own earlier "yes" (the server's one-use
  // confirmation allows at most one order), but its result is not saved and it issues no cursor.
  hang()
  const late = (await claimed.text()).trim().split('\n').map(s => JSON.parse(s) as Event)
  assert.ok(f.stats.placed <= 1, 'never more than one order')
  assert.ok(!late.some(e => e.type === 'done'), 'stale holder issues no cursor')
  assert.ok(late.some(e => e.type === 'text' && /Connection interrupted/.test(e.text)))
}))

test('PGC-09 a profile change on another instance clears the approval', {skip}, () => isolated(async pool => {
  const {f, one, two, post} = instances(pool)
  const sync = await rows(await post(one))
  f.queue.push(preview)
  const offer = await rows(await post(one, 'checkout', sync.cursor))
  f.stats.profile = 2
  assert.equal((await post(two, 'yes', offer.cursor)).status, 409)
  const fresh = await rows(await post(two))
  await rows(await post(two, 'yes', fresh.cursor))
  assert.equal(f.stats.placed, 0)
}))
