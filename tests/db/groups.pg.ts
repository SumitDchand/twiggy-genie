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

test('PGG-02 R58 members, baseline, cancel and clear; a cancelled link stays closed', {skip}, () => isolated(async pool => {
  const repo = postgresGroups(pool)
  const d = 'e'.repeat(64)
  await repo.open({digest:d, hostUserId:'host', restaurantId:'R001', expiresAt:new Date(Date.now() + 3600_000), closedAt:null})
  await repo.join(d, {userId:'host', displayName:'Sumit'})
  await repo.join(d, {userId:'f1', displayName:'Asha'})
  await repo.join(d, {userId:'f1', displayName:'Asha K'})
  assert.deepEqual(await repo.members(d), [{userId:'host', displayName:'Sumit'}, {userId:'f1', displayName:'Asha K'}], 'join order kept; rejoin renames')
  assert.equal(await repo.baseline(d), null)
  await repo.setBaseline(d, {D0001:2})
  assert.deepEqual(await repo.baseline(d), {D0001:2})
  await repo.change(d, {userId:'f1', displayName:'Asha K', dishId:'D0002'}, 1)
  assert.equal(await repo.cancelledAt(d), null)
  const at = new Date()
  await repo.cancel(d, at)
  await repo.cancel(d, new Date(at.getTime() + 60_000))
  const g = await repo.get(d)
  assert.ok(g?.closedAt, 'cancel closes the link')
  assert.equal((await repo.cancelledAt(d))?.getTime(), at.getTime(), 'the first cancel time is kept')
  await repo.clearItems(d)
  assert.deepEqual(await repo.items(d), [])
  assert.deepEqual(await repo.baseline(d), {D0001:2}, 'the baseline is kept for the record')
  await assert.rejects(pool.query("INSERT INTO tg_group_members (token_digest,user_id,display_name) VALUES ($1,'f1','')", ['f'.repeat(64)]), 'unknown link or empty name is refused')
}))

test('PGG-03 R58 without the new tables (not yet applied): reads fall back, writes are skipped, nothing throws', {skip}, () => isolated(async pool => {
  await pool.query('DROP TABLE tg_group_members; DROP TABLE tg_group_state')
  const repo = postgresGroups(pool)
  const d = '1'.repeat(64)
  await repo.open({digest:d, hostUserId:'host', restaurantId:'R001', expiresAt:new Date(Date.now() + 3600_000), closedAt:null})
  await repo.join(d, {userId:'f1', displayName:'Asha'})
  assert.deepEqual(await repo.members(d), [])
  await repo.setBaseline(d, {D0001:1})
  assert.equal(await repo.baseline(d), null)
  await repo.cancel(d, new Date())
  assert.ok((await repo.get(d))?.closedAt, 'cancel still closes the link')
  assert.equal(await repo.cancelledAt(d), null)
}))

test('PGG-R59 lockProfile attaches guests’ portions from the host’s latest unclosed link only, never stored', {skip}, () => isolated(async pool => {
  const {transactionRepo} = await import('../../src/db/postgres.ts')
  const {activeGroupOf} = await import('../../src/db/groups.ts')
  const repo = postgresGroups(pool)
  const lock = async () => {
    const client = await pool.connect()
    try { await client.query('BEGIN'); const p = await transactionRepo(client).lockProfile('host'); await client.query('COMMIT'); return p }
    finally { client.release() }
  }
  assert.equal((await lock())?.guestPortions, undefined, 'no group: nothing waived')
  assert.equal(await activeGroupOf(pool)('host'), null)
  const d = 'f'.repeat(64)
  await repo.open({digest:d, hostUserId:'host', restaurantId:'R001', expiresAt:new Date(Date.now() + 3600_000), closedAt:null})
  await repo.change(d, {userId:'f1', displayName:'Asha', dishId:'D0007'}, 1)
  await repo.change(d, {userId:'f1', displayName:'Asha', dishId:'D0007'}, 1)
  await repo.change(d, {userId:'host', displayName:'Host', dishId:'D0008'}, 1)
  assert.deepEqual((await lock())?.guestPortions, {D0007:2}, 'guests’ portions only; the host’s own are not waived')
  assert.equal((await activeGroupOf(pool)('host'))?.restaurantId, 'R001', 'the open link’s restaurant, after a refresh too')
  const {rows} = await pool.query("SELECT profile ? 'guestPortions' AS stored FROM tg_users WHERE id = 'host'")
  assert.equal(rows[0].stored, false, 'never written into the stored profile')
  await repo.close('host', new Date())
  assert.equal((await lock())?.guestPortions, undefined, 'closed (placed or cancelled): the waiver ends')
  assert.equal(await activeGroupOf(pool)('host'), null)
}))

test('PGG-R59b reads share the profile lock: polls never queue behind each other, but still wait for a writer', {skip}, () => isolated(async pool => {
  const {transactionRepo, postgresRepo} = await import('../../src/db/postgres.ts')
  const {createCommerceService} = await import('../../src/domain/commerce.ts')
  const {createGroupService} = await import('../../src/domain/group.ts')
  const restaurants = JSON.parse(read('twiggy_genie_v1/restaurants.json')), dishes = JSON.parse(read('twiggy_genie_v1/dishes.json'))
  await pool.query("INSERT INTO tg_restaurants (id, data) SELECT r->>'id', r FROM jsonb_array_elements($1::jsonb) r", [JSON.stringify(restaurants)])
  await pool.query("INSERT INTO tg_dishes (id, restaurant_id, data) SELECT d->>'id', d->>'restaurant_id', d FROM jsonb_array_elements($1::jsonb) d", [JSON.stringify(dishes)])
  const place = restaurants.find((r:{city:string, is_open:boolean}) => r.city === 'Bengaluru' && r.is_open)
  const dish = dishes.find((d:{restaurant_id:string, veg_type:string, allergens:string[]}) => d.restaurant_id === place.id && d.veg_type === 'veg' && !d.allergens.length)
  const commerce = createCommerceService(postgresRepo(pool))
  const profile = async (id:string) => (await pool.query('SELECT profile FROM tg_users WHERE id = $1', [id])).rows[0].profile
  const host = await profile('host'), friend = await profile('f1')
  assert.equal((await commerce.addToCart(host, {dish_id:dish.id, quantity:1, mode:'add'})).ok, true)
  const groups = createGroupService(postgresGroups(pool), commerce)
  const made = await groups.create(host); assert.ok(made.ok)
  const token = made.value.token
  const within = <T>(p:Promise<T>, ms:number) => Promise.race([p.then(v => ({done:true as const, v})), new Promise<{done:false}>(r => setTimeout(() => r({done:false}), ms))])
  const hold = async (how:'share'|'lock') => {
    const c = await pool.connect(); await c.query('BEGIN')
    const tx = transactionRepo(c)
    const p = how === 'share' ? await tx.shareProfile!('host') : await tx.lockProfile('host')
    let open = true
    return {p, c, tx, end:async () => { if (!open) return; open = false; await c.query('COMMIT'); c.release() }}
  }
  // A slow reader holds the host's row (as a group poll on a slow database round trip did).
  const reader = await hold('share')
  try {
    const view = await within(groups.view(token, friend), 3000)
    assert.ok(view.done && view.v.ok, 'a guest’s group view does not wait for another reader')
    const cart = await within(commerce.viewCart(host, {}), 3000)
    assert.ok(cart.done && cart.v.ok, 'nor does the host’s cart check')
    const adding = commerce.addToCart(host, {dish_id:dish.id, quantity:1, mode:'add'})
    assert.equal((await within(adding, 400)).done, false, 'a cart change (exclusive lock) still waits for the reader')
    await reader.end()
    assert.equal((await adding).ok, true, 'and goes ahead once the reader is done')
  } finally { await reader.end() }
  // A writer holds the row and changes the profile: a read waits for it, then sees the new profile, never the old one.
  const writer = await hold('lock')
  let late:Promise<unknown>
  try {
    await writer.c.query("UPDATE tg_users SET profile = jsonb_set(profile, '{budget}', '3000') WHERE id = 'host'")
    late = commerce.viewCart(host, {})
    assert.equal((await within(late, 400)).done, false, 'a read waits while a writer holds the profile')
  } finally { await writer.end() }
  const after = await late!
  assert.ok((after as {ok:boolean, value:{budget:number}}).ok)
  assert.equal((after as {value:{budget:number}}).value.budget, 3000, 'and reads the committed profile')
}))

test('PGG-R60 the stream stamp changes on every change others can see (join, add, remove, host cart, close) and only then', {skip}, () => isolated(async pool => {
  const {postgresRepo} = await import('../../src/db/postgres.ts')
  const {createCommerceService} = await import('../../src/domain/commerce.ts')
  const {createGroupService, digestOf} = await import('../../src/domain/group.ts')
  const {groupStampOf} = await import('../../src/db/groups.ts')
  const restaurants = JSON.parse(read('twiggy_genie_v1/restaurants.json')), dishes = JSON.parse(read('twiggy_genie_v1/dishes.json'))
  await pool.query("INSERT INTO tg_restaurants (id, data) SELECT r->>'id', r FROM jsonb_array_elements($1::jsonb) r", [JSON.stringify(restaurants)])
  await pool.query("INSERT INTO tg_dishes (id, restaurant_id, data) SELECT d->>'id', d->>'restaurant_id', d FROM jsonb_array_elements($1::jsonb) d", [JSON.stringify(dishes)])
  const place = restaurants.find((r:{city:string, is_open:boolean}) => r.city === 'Bengaluru' && r.is_open)
  const [a, b] = dishes.filter((d:{restaurant_id:string, veg_type:string, allergens:string[]}) => d.restaurant_id === place.id && d.veg_type === 'veg' && !d.allergens.length)
  const commerce = createCommerceService(postgresRepo(pool))
  const profile = async (id:string) => (await pool.query('SELECT profile FROM tg_users WHERE id = $1', [id])).rows[0].profile
  const host = await profile('host'), friend = await profile('f1')
  assert.ok((await commerce.addToCart(host, {dish_id:a.id, quantity:1, mode:'add'})).ok)
  const groups = createGroupService(postgresGroups(pool), commerce)
  const made = await groups.create(host); assert.ok(made.ok)
  const token = made.value.token, stamp = groupStampOf(pool)
  assert.equal(await stamp(digestOf('not a real token')), null, 'an unknown link has no stamp')
  const seen = [await stamp(digestOf(token))]
  const step = async (what:string, change:() => Promise<unknown>) => {
    await change()
    const now = await stamp(digestOf(token))
    assert.notEqual(now, seen.at(-1), what + ' changes the stamp')
    seen.push(now)
  }
  assert.equal(await stamp(digestOf(token)), seen[0], 'nothing changed: the same stamp')
  await groups.view(token, friend)
  assert.equal(await stamp(digestOf(token)), seen[0], 'reading the view changes nothing')
  await step('a friend joining', () => groups.join(token, friend, 'Asha'))
  await step('a friend adding a dish', () => groups.add(token, friend, b.id, 'Asha'))
  await step('the same friend adding another portion', () => groups.add(token, friend, b.id, 'Asha'))
  await step('the friend removing a portion', () => groups.remove(token, friend, b.id))
  await step('the host changing their own cart', async () => {
    const r = await commerce.addToCart(host, {dish_id:a.id, quantity:1, mode:'add'})
    assert.ok(r.ok, JSON.stringify(r))
  })
  await step('the host cancelling', () => groups.cancel(token, host))
  assert.match(seen.at(-1)!, /:closed$/)
  assert.equal(new Set(seen).size, seen.length, 'every stamp in the sequence is distinct')
}))
