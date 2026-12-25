// R42 (bonus X3): group orders. Real commerce service on the in-memory repo, an in-memory group repo, synthetic users.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createGroupService, digestOf, friendBlock, GROUP_LIMITS, type GroupItem, type GroupRecord, type GroupRepo} from '../../src/domain/group.ts'
import {createGroupRoute} from '../../src/server/groupRoute.ts'
import type {Dish, Restaurant, UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo, type MemoryFaults} from './memoryRepo.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const restaurants:Restaurant[] = read('twiggy_genie_v1/restaurants.json')
const dishes:Dish[] = read('twiggy_genie_v1/dishes.json')
const base:UserContext = read('src/domain/examples/slice1.json').fixture_users.u_example
const user = (userId:string, extra:Partial<UserContext> = {}) => ({...base, userId, diet:'nonveg', allergens:[], allergenTagsAcknowledged:false, budget:2000, ...extra}) as UserContext

function memoryGroups():GroupRepo & {rows:GroupRecord[], items_:Map<string, GroupItem[]>} {
  const rows:GroupRecord[] = []
  const items_ = new Map<string, GroupItem[]>()
  return {rows, items_,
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
  assert.ok(old.ok && !old.value.open)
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
