/**
 * R42 (bonus X3) group-order storage on REAL PostgreSQL, in a fresh disposable schema (tg_test_<uuid>, dropped
 * afterwards) inside the loopback twiggy_test database only. Synthetic users. Not in the offline glob:
 *   TEST_DATABASE_URL=postgresql://…@127.0.0.1:…/twiggy_test node --test tests/db/groups.pg.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {openPool} from '../../src/db/pool.ts'
import {postgresGroups} from '../../src/db/groups.ts'

const read = (p:string) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8')
const skip = process.env.TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL not set (needs loopback twiggy_test)'

async function isolated(run:(pool:ReturnType<typeof openPool>) => Promise<void>) {
  const u = new URL(process.env.TEST_DATABASE_URL!)
  if (u.hostname !== '127.0.0.1' || u.pathname !== '/twiggy_test') throw new Error('Only loopback twiggy_test is allowed')
  const schema = 'tg_test_' + randomUUID().replaceAll('-', '')
  const admin = openPool(process.env.TEST_DATABASE_URL!)
  try {
    await admin.query('CREATE SCHEMA ' + schema)
    const pool = openPool(process.env.TEST_DATABASE_URL!, schema)
    try {
      for (const f of ['schema', 'accounts', 'groups', 'groups']) await pool.query(read('src/db/' + f + '.sql')) // twice: idempotent
      for (const id of ['host', 'f1']) {
        const profile = {userId:id, diet:'veg', allergens:[], unrecognizedAllergens:[], city:'Bengaluru', budget:2000,
          profileVersion:1, address:{label:'Synthetic street', lat:12.97, lng:77.59, source:'city-centroid'}}
        await pool.query('INSERT INTO tg_users (id, profile) VALUES ($1, $2::jsonb)', [id, JSON.stringify(profile)])
      }
      await run(pool)
    } finally { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE') }
  } finally { await admin.end() }
}

test('PGG-01 one open link per host; portions go up and down and a row never holds 0', {skip}, () => isolated(async pool => {
  const repo = postgresGroups(pool)
  const [a, b] = ['a', 'b'].map(c => c.repeat(64))
  const later = new Date(Date.now() + 3600_000)
  await repo.open({digest:a, hostUserId:'host', restaurantId:'R001', expiresAt:later, closedAt:null})
  await repo.open({digest:b, hostUserId:'host', restaurantId:'R002', expiresAt:later, closedAt:null})
  assert.ok((await repo.get(a))?.closedAt, 'the first link is closed by the second')
  assert.equal((await repo.get(b))?.closedAt, null)
  await assert.rejects(pool.query("INSERT INTO tg_groups (token_digest,host_user_id,restaurant_id,expires_at) VALUES ($1,'host','R003',$2)", ['c'.repeat(64), later]),
    /tg_groups_one_open/, 'the unique index backs the rule')
  const item = {userId:'f1', displayName:'Asha', dishId:'D0001'}
  await repo.change(b, item, 1); await repo.change(b, item, 1)
  assert.deepEqual(await repo.items(b), [{...item, quantity:2}])
  await repo.change(b, item, -1)
  assert.deepEqual((await repo.items(b)).map(i => i.quantity), [1])
  await repo.change(b, item, -1)
  assert.deepEqual(await repo.items(b), [], 'deleted at 1 → 0')
  await repo.close('host', new Date())
  assert.ok((await repo.get(b))?.closedAt)
  assert.equal(await repo.get('d'.repeat(64)), null)
}))
