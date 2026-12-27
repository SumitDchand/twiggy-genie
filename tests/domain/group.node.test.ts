// R42 (bonus X3): group orders. Real commerce service on the in-memory repo, an in-memory group repo, synthetic users.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createGroupService, digestOf, friendBlock, GROUP_LIMITS, type GroupItem, type GroupMember, type GroupRecord, type GroupRepo} from '../../src/domain/group.ts'
import {createGroupRoute} from '../../src/server/groupRoute.ts'
import type {Dish, Restaurant, UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo, type MemoryFaults} from './memoryRepo.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const restaurants:Restaurant[] = read('twiggy_genie_v1/restaurants.json')
const dishes:Dish[] = read('twiggy_genie_v1/dishes.json')
const base:UserContext = read('src/domain/examples/slice1.json').fixture_users.u_example
const user = (userId:string, extra:Partial<UserContext> = {}) => ({...base, userId, diet:'nonveg', allergens:[], allergenTagsAcknowledged:false, budget:2000, ...extra}) as UserContext

function memoryGroups():GroupRepo & {rows:GroupRecord[], items_:Map<string, GroupItem[]>, members_:Map<string, GroupMember[]>} {
  const rows:GroupRecord[] = []
  const items_ = new Map<string, GroupItem[]>()
  const members_ = new Map<string, GroupMember[]>()
  const state_ = new Map<string, {baseline:Record<string, number>|null, cancelled:Date|null}>()
  return {rows, items_, members_,
    async members(d) { return (members_.get(d) ?? []).map(m => ({...m})) },
    async baseline(d) { return state_.get(d)?.baseline ?? null },
    async setBaseline(d, b) { state_.set(d, {...state_.get(d) ?? {cancelled:null}, baseline:{...b}}) },
    async cancel(d, at) { const r = rows.find(x => x.digest === d); if (r && !r.closedAt) r.closedAt = at; state_.set(d, {baseline:state_.get(d)?.baseline ?? null, cancelled:state_.get(d)?.cancelled ?? at}) },
    async cancelledAt(d) { return state_.get(d)?.cancelled ?? null },
    async clearItems(d) { items_.delete(d) },
    async join(d, m) {
      const list = members_.get(d) ?? []; members_.set(d, list)
      const hit = list.find(x => x.userId === m.userId)
      if (hit) hit.displayName = m.displayName; else list.push({...m})
    },
    async open(g) { for (const r of rows) if (r.hostUserId === g.hostUserId && !r.closedAt) r.closedAt = new Date(); rows.push({...g}) },
    async get(d) { return rows.find(r => r.digest === d) ?? null },
    async close(h, at) { for (const r of rows) if (r.hostUserId === h && !r.closedAt) r.closedAt = at },
    async items(d) { return (items_.get(d) ?? []).map(i => ({...i})) },
    async change(d, item, delta) {
      const list = items_.get(d) ?? []; items_.set(d, list)
      const hit = list.find(i => i.userId === item.userId && i.dishId === item.dishId)
      if (hit) { hit.quantity += delta; hit.displayName = item.displayName; if (hit.quantity <= 0) list.splice(list.indexOf(hit), 1) }
      else if (delta > 0) list.push({...item, quantity:delta})
    },
  }
}

// An open Bengaluru restaurant with a veg dish without peanut, a peanut-tagged dish and a non-veg dish.
const place = restaurants.find(r => r.city === 'Bengaluru' && r.is_open && dishes.some(d => d.restaurant_id === r.id && d.veg_type === 'nonveg') &&
  dishes.some(d => d.restaurant_id === r.id && d.allergens.includes('peanut')) && dishes.some(d => d.restaurant_id === r.id && d.veg_type === 'veg' && !d.allergens.length))!
const menu = dishes.filter(d => d.restaurant_id === place.id)
const vegPlain = menu.find(d => d.veg_type === 'veg' && !d.allergens.length)!
const peanut = menu.find(d => d.allergens.includes('peanut'))!
const meat = menu.find(d => d.veg_type === 'nonveg')!

function world() {
  const host = user('host-1'), friend = user('friend-1', {diet:'veg'}), nutty = user('friend-2', {allergens:['peanut'], allergenTagsAcknowledged:true}),
    unacked = user('friend-3', {allergens:['peanut']})
  const extra = Array.from({length:GROUP_LIMITS.FRIENDS + 1}, (_, i) => user('crowd-' + i))
  const faults:MemoryFaults = {}
  const repo = makeMemoryRepo({users:[host, friend, nutty, unacked, ...extra], restaurants, dishes}, faults)
  const commerce = createCommerceService(repo)
  let clock = Date.UTC(2026, 11, 25, 7, 0)
  const groups = memoryGroups()
  const service = createGroupService(groups, commerce, () => new Date(clock))
  return {host, friend, nutty, unacked, extra, commerce, groups, service, faults, tick:(ms:number) => { clock += ms }}
}

test('a host needs a dish in the cart; the link stores only a digest and lasts 3 hours', async () => {
  const w = world()
  const empty = await w.service.create(w.host)
  assert.equal(empty.ok, false)
  assert.equal(!empty.ok && empty.error, 'EMPTY_CART')
  assert.ok((await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})).ok)
  const made = await w.service.create(w.host)
  assert.ok(made.ok)
  assert.match(made.value.token, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(w.groups.rows[0].digest, digestOf(made.value.token))
  assert.ok(!JSON.stringify(w.groups.rows).includes(made.value.token), 'raw token is never stored')
  assert.equal(w.groups.rows[0].restaurantId, place.id)
  assert.equal(new Date(made.value.expiresAt).getTime() - Date.UTC(2026, 11, 25, 7, 0), 3 * 3600_000)
  // A second link closes the first.
  const again = await w.service.create(w.host)
  assert.ok(again.ok)
  const old = await w.service.view(made.value.token, w.friend)
  // R58: a closed link says so and shows nothing of the host's cart.
  assert.deepEqual(!old.ok && [old.error, old.message], ['CLOSED', 'This group order is closed: the host placed the order, closed the link, or it timed out.'])
})

test('friends add to the host’s cart; their own diet and allergies are checked, and the host sees who added what', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const made = await w.service.create(w.host); assert.ok(made.ok)
  const t = made.value.token
  const seen = await w.service.view(t, w.friend); assert.ok(seen.ok)
  assert.equal(seen.value.menu.find(d => d.id === meat.id)?.blocked, 'Not in your diet.')
  assert.equal(seen.value.menu.find(d => d.id === vegPlain.id)?.blocked, null)
  assert.ok(!JSON.stringify(seen.value).includes(place.description.slice(0, 30)), 'restaurant description (untrusted) is not sent')
  // Diet: the veg friend cannot add the non-veg dish, even though the host could.
  const denied = await w.service.add(t, w.friend, meat.id, 'Asha')
  assert.ok(!denied.ok && denied.error === 'NOT_ALLOWED')
  // R46 (D-17): an allergy without the saved "don't ask" consent no longer pauses: a dish whose tags don't list it
  // can be added (the page shows the tag limit above the menu).
  assert.equal((await w.service.view(t, w.unacked)).ok, true)
  // Allergy with the acknowledgement: a dish tagged with it is refused, an untagged one is allowed.
  const nut = await w.service.add(t, w.nutty, peanut.id, 'Meera')
  assert.ok(!nut.ok && /peanut/.test(nut.message))
  const ok = await w.service.add(t, w.friend, vegPlain.id, 'Asha')
  assert.ok(ok.ok)
  const line = ok.value.cart.items.find(i => i.dish_id === vegPlain.id)!
  assert.deepEqual([line.quantity, line.mine, line.by], [2, 1, ['Asha']])
  const hostCart = await w.commerce.viewCart(w.host, {}); assert.ok(hostCart.ok)
  assert.equal(hostCart.value.items.find(i => i.dish_id === vegPlain.id)?.quantity, 2, 'the dish is in the host’s own cart')
  const asHost = await w.service.view(t, w.host); assert.ok(asHost.ok && asHost.value.isHost && asHost.value.people === 1)
})

test('the host’s own allergen rules apply to dishes friends add', async () => {
  const w = world()
  const host = user('host-1', {allergens:['peanut'], allergenTagsAcknowledged:true})
  const repo = makeMemoryRepo({users:[host, w.friend], restaurants, dishes})
  const commerce = createCommerceService(repo)
  const service = createGroupService(memoryGroups(), commerce)
  await commerce.addToCart(host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const made = await service.create(host); assert.ok(made.ok)
  const view = await service.view(made.value.token, w.friend); assert.ok(view.ok)
  assert.match(view.value.menu.find(d => d.id === peanut.id)!.blocked!, /host’s profile/)
  const tried = await service.add(made.value.token, w.friend, peanut.id, 'Asha')
  assert.ok(!tried.ok)
  const cart = await commerce.viewCart(host, {}); assert.ok(cart.ok)
  assert.ok(!cart.value.items.some(i => i.dish_id === peanut.id))
})

test('friends remove only what they added; names, limits and expiry are enforced', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const made = await w.service.create(w.host); assert.ok(made.ok)
  const t = made.value.token
  assert.ok(!(await w.service.add(t, w.friend, vegPlain.id, '<script>')).ok, 'name must be plain')
  assert.ok((await w.service.add(t, w.friend, vegPlain.id, 'Asha')).ok)
  assert.equal((await w.service.remove(t, w.nutty, vegPlain.id) as {error?:string}).error, 'NOT_YOURS')
  const removed = await w.service.remove(t, w.friend, vegPlain.id); assert.ok(removed.ok)
  assert.deepEqual(removed.value.cart.items.map(i => [i.quantity, i.mine]), [[1, 0]], 'the host’s own portion stays')
  for (let i = 0; i < GROUP_LIMITS.PORTIONS; i++) assert.ok((await w.service.add(t, w.friend, vegPlain.id, 'Asha')).ok)
  const over = await w.service.add(t, w.friend, vegPlain.id, 'Asha')
  assert.ok(!over.ok && over.error === 'LIMIT')
  for (const [i, u] of w.extra.slice(0, GROUP_LIMITS.FRIENDS - 1).entries()) assert.ok((await w.service.add(t, u, vegPlain.id, 'Guest ' + i)).ok)
  const crowd = await w.service.add(t, w.extra.at(-1)!, vegPlain.id, 'Late')
  assert.ok(!crowd.ok && crowd.error === 'LIMIT')
  w.tick(3 * 3600_000 + 1)
  const late = await w.service.add(t, w.nutty, vegPlain.id, 'Meera')
  assert.ok(!late.ok && late.error === 'CLOSED')
  assert.ok(!(await w.service.view('not-a-token', w.friend)).ok)
})

test('POST /api/group: same origin, JSON, signed in; errors never change anything', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const origin = 'http://127.0.0.1:3291'
  const route = createGroupRoute({origin, service:w.service, user:async req => req.headers.get('x-test-user') === 'host' ? w.host : req.headers.get('x-test-user') === 'friend' ? w.friend : null})
  const call = (body:unknown, who = 'host', headers:Record<string, string> = {}) => route(new Request(origin + '/api/group', {method:'POST',
    headers:{origin, 'content-type':'application/json', 'x-test-user':who, ...headers}, body:typeof body === 'string' ? body : JSON.stringify(body)}))
  assert.equal((await call({action:'create'}, 'host', {origin:'https://evil.example'})).status, 403)
  assert.equal((await call({action:'create'}, 'host', {'content-type':'text/plain'})).status, 415)
  assert.equal((await call('{', 'host')).status, 400)
  assert.equal((await call({action:'create'}, 'nobody')).status, 401)
  assert.equal((await call({action:'place_order'})).status, 400, 'no ordering action exists')
  const made = await call({action:'create'}); assert.equal(made.status, 200)
  const {token} = await made.json() as {token:string}
  const added = await call({action:'add', token, dish_id:vegPlain.id, name:'Asha'}, 'friend'); assert.equal(added.status, 200)
  assert.equal((await call({action:'add', token, dish_id:meat.id, name:'Asha'}, 'friend')).status, 422)
  assert.equal((await call({action:'view', token:'x'.repeat(43)}, 'friend')).status, 404)
  const down = createGroupRoute({origin, service:{...w.service, view:async () => { throw Error('relation "tg_groups" does not exist') }}, user:async () => w.friend})
  assert.equal((await down(new Request(origin + '/api/group', {method:'POST', headers:{origin, 'content-type':'application/json'}, body:JSON.stringify({action:'view', token})}))).status, 503)
})

test('friendBlock is conservative about unrecognised allergy labels', () => {
  assert.match(friendBlock(user('x', {unrecognizedAllergens:['kiwi']}), vegPlain)!, /can’t check/)
  assert.equal(friendBlock(user('x'), vegPlain), null)
})

// R43: the host picks how long the link stays open; anything but the offered spans falls back to 3 hours.
test('the host picks 30, 60, 120 or 180 minutes; other values mean 3 hours', async () => {
  const w = world()
  assert.ok((await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})).ok)
  const start = Date.UTC(2026, 11, 25, 7, 0)
  for (const [asked, minutes] of [[30, 30], [60, 60], [120, 120], [180, 180], [45, 180], ['30', 180], [-5, 180], [undefined, 180]] as const) {
    const made = await w.service.create(w.host, asked)
    assert.ok(made.ok)
    assert.equal(made.ok && Date.parse(made.value.expiresAt) - start, minutes * 60_000, String(asked))
  }
  const short = await w.service.create(w.host, 30)
  assert.ok(short.ok)
  assert.ok(short.ok && (await w.service.add(short.value.token, w.friend, vegPlain.id, 'Asha')).ok)
  w.tick(30 * 60_000)
  const late = short.ok ? await w.service.add(short.value.token, w.friend, vegPlain.id, 'Asha') : null
  assert.equal(late && !late.ok && late.error, 'CLOSED')
})

test('the route passes the chosen minutes through', async () => {
  let got:unknown = 'unset'
  const route = createGroupRoute({origin:'http://g.test', user:async () => user('host-9'),
    service:{create:async (_me:UserContext, minutes:unknown) => { got = minutes; return {ok:true, value:{token:'t', expiresAt:'x', restaurant:'r'}} }} as never})
  const r = await route(new Request('http://g.test/api/group', {method:'POST', headers:{origin:'http://g.test', 'content-type':'application/json'},
    body:JSON.stringify({action:'create', minutes:60})}))
  assert.equal(r.status, 200)
  assert.equal(got, 60)
})

// R43: two people editing the host's cart at once (Swiggy's write-up names lost orders as the main group-cart risk).
test('a friend’s add that loses a cart race is retried; one that keeps losing records nothing and says so', async () => {
  const w = world()
  assert.ok((await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})).ok)
  const made = await w.service.create(w.host)
  assert.ok(made.ok)
  const token = made.ok ? made.value.token : ''
  w.faults.casFailures = 1
  const raced = await w.service.add(token, w.friend, vegPlain.id, 'Asha')
  assert.equal(w.faults.casFailures, 0)
  assert.ok(raced.ok)
  assert.equal(raced.ok && raced.value.cart.items[0]!.quantity, 2)
  w.faults.casFailures = 50
  const lost = await w.service.add(token, w.friend, vegPlain.id, 'Asha')
  w.faults.casFailures = 0
  assert.equal(!lost.ok && lost.error, 'CONFLICT')
  assert.deepEqual((await w.groups.items(digestOf(token))).map(i => i.quantity), [1])
  const cart = await w.commerce.viewCart(w.host)
  assert.equal(cart.ok && cart.value.items[0]!.quantity, 2)
})

test('R48: a friend’s removal that loses a cart race is retried and applied once; one that keeps losing changes nothing', async () => {
  const w = world()
  assert.ok((await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})).ok)
  const made = await w.service.create(w.host)
  const token = made.ok ? made.value.token : ''
  for (let i = 0; i < 2; i++) assert.ok((await w.service.add(token, w.friend, vegPlain.id, 'Asha')).ok)
  const qty = async () => { const c = await w.commerce.viewCart(w.host); return c.ok ? c.value.items[0]?.quantity ?? 0 : -1 }
  assert.equal(await qty(), 3)
  w.faults.casFailures = 2
  const raced = await w.service.remove(token, w.friend, vegPlain.id)
  assert.equal(w.faults.casFailures, 0, 'both forced races were hit')
  assert.ok(raced.ok, 'retried instead of a 409')
  assert.equal(await qty(), 2, 'removed exactly one portion')
  assert.deepEqual((await w.groups.items(digestOf(token))).map(i => i.quantity), [1])
  w.faults.casFailures = 50
  const lost = await w.service.remove(token, w.friend, vegPlain.id)
  w.faults.casFailures = 0
  assert.equal(!lost.ok && lost.error, 'CONFLICT')
  assert.equal(await qty(), 2, 'a removal that never wins changes nothing')
  assert.deepEqual((await w.groups.items(digestOf(token))).map(i => i.quantity), [1])
})

// ---- R58: participants, attribution, cancel and revocation ----
const other = menu.find(d => d.id !== vegPlain.id && d.veg_type === 'veg' && !d.allergens.length) ?? menu.find(d => d.id !== vegPlain.id && d.veg_type !== 'nonveg' && !d.allergens.includes('peanut'))!
const qtyOf = async (w:ReturnType<typeof world>) => {
  const c = await w.commerce.viewCart(w.host); assert.ok(c.ok)
  return Object.fromEntries(c.value.items.map(i => [i.dish_id, i.quantity]))
}

test('R58: participants are listed host first with names and icons; user ids never reach the page', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const made = await w.service.create(w.host, 60, 'Sumit'); assert.ok(made.ok)
  const t = made.value.token
  const joined = await w.service.join(t, w.friend, 'Sam'); assert.ok(joined.ok)
  assert.ok(joined.value.joined)
  const second = await w.service.join(t, w.nutty, 'Sana'); assert.ok(second.ok)
  const v = second.value
  assert.deepEqual(v.participants.map(p => [p.name, p.host, p.you, p.letter]), [['Sumit', true, false, 'S'], ['Sam', false, false, 'S'], ['Sana', false, true, 'S']])
  const tones = v.participants.map(p => p.tone)
  assert.equal(new Set(tones).size, 3, 'three people called S… get three different tones')
  assert.equal(v.hostName, 'Sumit')
  const text = JSON.stringify(v)
  for (const id of [w.host.userId, w.friend.userId, w.nutty.userId]) assert.ok(!text.includes(id), 'no user id in the view: ' + id)
  assert.ok(v.participants.every(p => /^[A-Za-z0-9_-]{12}$/.test(p.key)))
  // A join needs a plain name; joining again only renames.
  assert.equal((await w.service.join(t, w.friend, '') as {error?:string}).error, 'NAME')
  const renamed = await w.service.join(t, w.friend, 'Sammy'); assert.ok(renamed.ok)
  assert.deepEqual(renamed.value.participants.map(p => p.name), ['Sumit', 'Sammy', 'Sana'])
})

test('R58: every addition is attributed, the host’s own included, in one entry each', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const made = await w.service.create(w.host, 60, 'Sumit'); assert.ok(made.ok)
  const t = made.value.token
  assert.ok((await w.service.add(t, w.friend, vegPlain.id, 'Tara')).ok)
  // The host adds on the group page too: still one host entry, listed first.
  const mixed = await w.service.add(t, w.host, vegPlain.id, 'Sumit'); assert.ok(mixed.ok)
  const line = mixed.value.cart.items.find(i => i.dish_id === vegPlain.id)!
  assert.deepEqual(line.added.map(a => [a.name, a.host, a.quantity]), [['Sumit', true, 2], ['Tara', false, 1]])
  assert.equal(new Set(line.added.map(a => a.key)).size, line.added.length, 'no duplicate keys')
  const host = mixed.value.participants.find(p => p.host)!, tara = mixed.value.participants.find(p => p.name === 'Tara')!
  assert.deepEqual([host.portions, tara.portions], [2, 1])
  assert.equal(line.added[0].tone, host.tone, 'the same icon on the dish as in the participant list')
})

test('R58: the host cancels early: group dishes come out, earlier ones stay, and the link stops working everywhere', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:2, mode:'add'})
  const made = await w.service.create(w.host, 60, 'Sumit'); assert.ok(made.ok)
  const t = made.value.token
  assert.ok((await w.service.join(t, w.friend, 'Tara')).ok)
  assert.ok((await w.service.add(t, w.friend, vegPlain.id, 'Tara')).ok)
  assert.ok((await w.service.add(t, w.friend, other.id, 'Tara')).ok)
  // The host adds in Genie during the group: that is part of the group too.
  assert.ok((await w.commerce.addToCart(w.host, {dish_id:other.id, quantity:1, mode:'add'})).ok)
  assert.deepEqual(await qtyOf(w), {[vegPlain.id]:3, [other.id]:2})
  // Only the host can cancel.
  const notHost = await w.service.cancel(t, w.friend)
  assert.equal(!notHost.ok && notHost.error, 'NOT_YOURS')
  assert.deepEqual(await qtyOf(w), {[vegPlain.id]:3, [other.id]:2}, 'a refused cancel changes nothing')
  const done = await w.service.cancel(t, w.host); assert.ok(done.ok)
  assert.deepEqual(done.value, {cancelled:true, removed:3, kept:2})
  assert.deepEqual(await qtyOf(w), {[vegPlain.id]:2}, 'only the pre-group portions remain')
  assert.deepEqual(await w.groups.items(digestOf(t)), [], 'the group’s records are cleared')
  // Revoked for everyone: view, join, add, remove and a second cancel.
  const msg = 'The host cancelled this group order. This link no longer works.'
  for (const r of [await w.service.view(t, w.friend), await w.service.view(t, w.host), await w.service.join(t, w.nutty, 'Meera'),
    await w.service.add(t, w.friend, vegPlain.id, 'Tara'), await w.service.remove(t, w.friend, vegPlain.id), await w.service.cancel(t, w.host)])
    assert.deepEqual(!r.ok && [r.error, r.message], ['CLOSED', msg])
  assert.deepEqual(await qtyOf(w), {[vegPlain.id]:2}, 'stale-link calls change nothing')
})

test('R58: a group started from an empty cart keeps nothing on cancel', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const made = await w.service.create(w.host, 60, 'Sumit', 'none'); assert.ok(made.ok)
  assert.ok((await w.service.add(made.value.token, w.friend, vegPlain.id, 'Tara')).ok)
  const done = await w.service.cancel(made.value.token, w.host); assert.ok(done.ok)
  assert.deepEqual(done.value, {cancelled:true, removed:2, kept:0})
  assert.deepEqual(await qtyOf(w), {})
})

test('R58: without a baseline (older link) only friends’ recorded portions come out', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:2, mode:'add'})
  const made = await w.service.create(w.host); assert.ok(made.ok)
  const t = made.value.token
  w.groups.baseline = async () => null // a link made before the state table existed
  assert.ok((await w.service.add(t, w.friend, vegPlain.id, 'Tara')).ok)
  const done = await w.service.cancel(t, w.host); assert.ok(done.ok)
  assert.deepEqual(await qtyOf(w), {[vegPlain.id]:2})
})

test('R58: a cancel that races cart writes retries; an add that lands after the cancel is taken back out', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const made = await w.service.create(w.host); assert.ok(made.ok)
  const t = made.value.token
  assert.ok((await w.service.add(t, w.friend, vegPlain.id, 'Tara')).ok)
  w.faults.casFailures = 2
  const done = await w.service.cancel(t, w.host)
  w.faults.casFailures = 0
  assert.ok(done.ok, 'retried')
  assert.deepEqual(await qtyOf(w), {[vegPlain.id]:1})
  // An add already past the open check when the host cancelled: commerce adds, then the re-check takes it back out.
  const w2 = world()
  await w2.commerce.addToCart(w2.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const m2 = await w2.service.create(w2.host); assert.ok(m2.ok)
  const realGet = w2.groups.get.bind(w2.groups)
  let calls = 0
  w2.groups.get = async d => { calls++; const g = await realGet(d); if (calls === 2 && g) await w2.groups.cancel(d, new Date(Date.UTC(2026, 11, 25, 7, 1))); return realGet(d) }
  const late = await w2.service.add(m2.value.token, w2.friend, vegPlain.id, 'Tara')
  assert.equal(!late.ok && late.error, 'CLOSED')
  assert.deepEqual(await qtyOf(w2), {[vegPlain.id]:1}, 'the late portion was reverted')
  assert.deepEqual(await w2.groups.items(digestOf(m2.value.token)), [], 'and nothing was recorded')
})

test('R58: concurrent friends’ adds are all kept and attributed', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const made = await w.service.create(w.host); assert.ok(made.ok)
  const t = made.value.token
  const res = await Promise.all([w.service.add(t, w.friend, vegPlain.id, 'Tara'), w.service.add(t, w.nutty, vegPlain.id, 'Meera'), w.service.add(t, w.friend, other.id, 'Tara')])
  assert.ok(res.every(r => r.ok), JSON.stringify(res.map(r => !r.ok && r.error)))
  assert.deepEqual(await qtyOf(w), {[vegPlain.id]:3, [other.id]:1})
  const v = await w.service.view(t, w.host); assert.ok(v.ok)
  assert.deepEqual(v.value.cart.items.find(i => i.dish_id === vegPlain.id)!.added.map(a => [a.name, a.quantity]).sort(), [['Host', 1], ['Meera', 1], ['Tara', 1]])
})

test('R58: the route cancels for the host only and a stale link answers 410', async () => {
  const w = world()
  await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})
  const origin = 'http://127.0.0.1:3291'
  const route = createGroupRoute({origin, service:w.service, user:async req => req.headers.get('x-test-user') === 'host' ? w.host : w.friend})
  const call = (body:unknown, who = 'host') => route(new Request(origin + '/api/group', {method:'POST', headers:{origin, 'content-type':'application/json', 'x-test-user':who}, body:JSON.stringify(body)}))
  const made = await call({action:'create', minutes:60, name:'Sumit'}); assert.equal(made.status, 200)
  const {token} = await made.json() as {token:string}
  assert.equal((await call({action:'join', token, name:'Tara'}, 'friend')).status, 200)
  assert.equal((await call({action:'cancel', token}, 'friend')).status, 403)
  const ok = await call({action:'cancel', token}); assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), {cancelled:true, removed:0, kept:1})
  for (const body of [{action:'view', token}, {action:'add', token, dish_id:vegPlain.id, name:'Tara'}, {action:'join', token, name:'Tara'}]) {
    const r = await call(body, 'friend')
    assert.equal(r.status, 410, body.action)
    assert.match((await r.json() as {message:string}).message, /cancelled/)
  }
})
