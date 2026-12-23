/**
 * R32 (G2) preference memory on REAL PostgreSQL. Each case runs in a fresh disposable schema (tg_test_<uuid>,
 * dropped afterwards) inside the loopback twiggy_test database only. Synthetic users and sessions.
 * Not in the offline glob:
 *   TEST_DATABASE_URL=postgresql://…@127.0.0.1:…/twiggy_test node --test --test-timeout=120000 tests/agent/preferenceStore.pg.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {openPool} from '../../src/db/pool.ts'
import {postgresPreferenceStore,type Memory} from '../../src/agent/memoryStore.ts'

const read = (p:string) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8')
const skip = process.env.TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL not set (needs loopback twiggy_test)'
const [A, A2, B, OLD] = ['a', 'c', 'b', 'd'].map(c => c.repeat(64))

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
      for (const f of ['schema', 'accounts', 'chat', 'preferences', 'preferences']) await pool.query(read('src/db/' + f + '.sql')) // twice: idempotent
      for (const id of ['u1', 'u2']) {
        const profile = {userId:id, diet:'veg', allergens:[], unrecognizedAllergens:[], city:'Bengaluru', budget:2000,
          profileVersion:1, address:{label:'Synthetic street', lat:12.97, lng:77.59, source:'city-centroid'}}
        await pool.query('INSERT INTO tg_users (id, profile) VALUES ($1, $2::jsonb)', [id, JSON.stringify(profile)])
      }
      // A and A2: two live sessions of u1. B: u2. OLD: u1, revoked.
      for (const [d, u] of [[A, 'u1'], [A2, 'u1'], [B, 'u2'], [OLD, 'u1']])
        await pool.query("INSERT INTO tg_sessions (digest, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')", [d, u])
      await pool.query('UPDATE tg_sessions SET revoked_at = now() WHERE digest = $1', [OLD])
      await run(pool)
    } finally {
      await pool.end()
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    }
  } finally { await admin.end() }
}
const memory = (like:string):Memory => ({tastes:{like, dislikes:new Set(['okra']), spice:'mild'}, useHistory:true, recentOrders:['O-1']})

test('PGP-01 saved in one session, read in another session of the same account; other accounts see nothing', {skip}, () => isolated(async pool => {
  const store = postgresPreferenceStore(pool)
  assert.equal(await store.load(A), undefined)
  await store.save(A, memory('paneer'))
  const other = await store.load(A2)
  assert.equal(other?.tastes.like, 'paneer')
  assert.deepEqual([...other!.tastes.dislikes], ['okra'])
  assert.deepEqual(other?.recentOrders, ['O-1'])
  assert.equal(await store.load(B), undefined, 'another account')
  await store.save(A2, memory('dosa'))
  assert.equal((await store.load(A))?.tastes.like, 'dosa', 'one row per account, last write wins')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM tg_preferences')).rows[0].n, 1)
}))

test('PGP-02 a revoked or unknown session neither reads nor writes', {skip}, () => isolated(async pool => {
  const store = postgresPreferenceStore(pool)
  await store.save(A, memory('paneer'))
  assert.equal(await store.load(OLD), undefined)
  await store.save(OLD, memory('intruder'))
  await store.save('e'.repeat(64), memory('nobody'))
  assert.equal((await store.load(A))?.tastes.like, 'paneer')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM tg_preferences')).rows[0].n, 1)
}))

test('PGP-03 malformed stored memory reads as absent; oversize rows are refused by the table; rows go with the account', {skip}, () => isolated(async pool => {
  const store = postgresPreferenceStore(pool)
  await pool.query(`INSERT INTO tg_preferences (user_id, memory) VALUES ('u1', '{"useHistory":"yes"}'::jsonb)`)
  assert.equal(await store.load(A), undefined)
  await assert.rejects(pool.query(`UPDATE tg_preferences SET memory = jsonb_build_object('pad', repeat('x', 9000)) WHERE user_id = 'u1'`))
  await assert.rejects(pool.query(`INSERT INTO tg_preferences (user_id, memory) VALUES ('u2', '[]'::jsonb)`))
  await pool.query(`DELETE FROM tg_users WHERE id = 'u1'`)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM tg_preferences')).rows[0].n, 0)
}))
