// R59: in a group order each person's diet applies to their own dishes. A non-vegetarian guest can add a non-veg dish
// to a vegetarian host's group cart; the host's allergens, the guest's own diet and allergies, the budget and the
// host's review still apply. Real commerce and checkout services on the in-memory repo; synthetic users; nothing placed.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createGroupService} from '../../src/domain/group.ts'
import {guestDietWaived} from '../../src/domain/eligibility.ts'
import type {Dish, Restaurant, UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from './memoryRepo.ts'
import {memoryGroups} from './memoryGroups.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const restaurants:Restaurant[] = read('twiggy_genie_v1/restaurants.json')
const dishes:Dish[] = read('twiggy_genie_v1/dishes.json')
const base:UserContext = read('src/domain/examples/slice1.json').fixture_users.u_example
const user = (userId:string, extra:Partial<UserContext> = {}) => ({...base, userId, diet:'nonveg', allergens:[], allergenTagsAcknowledged:false, budget:5000, ...extra}) as UserContext

// An open Bengaluru restaurant with a plain veg dish, an untagged non-veg dish and a non-veg dish with an allergen tag.
const place = restaurants.find(r => r.city === 'Bengaluru' && r.is_open && dishes.some(d => d.restaurant_id === r.id && d.veg_type === 'veg' && !d.allergens.length) &&
  dishes.some(d => d.restaurant_id === r.id && d.veg_type !== 'veg' && !d.allergens.length) &&
  dishes.some(d => d.restaurant_id === r.id && d.veg_type !== 'veg' && d.allergens.length > 0))!
const menu = dishes.filter(d => d.restaurant_id === place.id)
const vegPlain = menu.find(d => d.veg_type === 'veg' && !d.allergens.length)!
const meat = menu.find(d => d.veg_type !== 'veg' && !d.allergens.length)!
const meatTagged = menu.find(d => d.veg_type !== 'veg' && d.allergens.length > 0)!
const hostAllergen = meatTagged.allergens[0]

function world() {
  // The host is vegetarian and avoids one allergen; Aman is non-vegetarian; Riya is vegetarian.
  const host = user('host-v', {diet:'veg', allergens:[hostAllergen], allergenTagsAcknowledged:true})
  const aman = user('guest-nv'), riya = user('guest-v', {diet:'veg'})
  const groups = memoryGroups()
  // As src/db/postgres.ts: portions guests added through the host's latest link that is not closed.
  const guestPortions = async (userId:string) => {
    const g = groups.rows.filter(r => r.hostUserId === userId && !r.closedAt).at(-1)
    const out:Record<string, number> = {}
    if (g) for (const i of await groups.items(g.digest)) if (i.userId !== userId) out[i.dishId] = (out[i.dishId] ?? 0) + i.quantity
    return out
  }
  const repo = makeMemoryRepo({users:[host, aman, riya], restaurants, dishes, guestPortions})
  const commerce = createCommerceService(repo)
  const now = () => new Date(Date.UTC(2026, 11, 27, 7, 0))
  const service = createGroupService(groups, commerce, now)
  const checkout = createCheckoutService(repo, {now})
  return {host, aman, riya, groups, commerce, service, checkout}
}

async function opened(w:ReturnType<typeof world>) {
  assert.ok((await w.commerce.addToCart(w.host, {dish_id:vegPlain.id, quantity:1, mode:'add'})).ok)
  const made = await w.service.create(w.host)
  assert.ok(made.ok)
  const token = made.value.token
  for (const [who, name] of [[w.aman, 'Aman'], [w.riya, 'Riya']] as const) assert.ok((await w.service.join(token, who, name)).ok)
  return token
}

test('R59 a non-veg guest adds a non-veg dish to a veg host’s group cart; the host can review it', async () => {
  const w = world()
  const token = await opened(w)
  const seen = await w.service.view(token, w.aman)
  assert.ok(seen.ok)
  assert.equal(seen.value.menu.find(d => d.id === meat.id)?.blocked, null, 'the guest’s own diet decides, not the host’s')
  const added = await w.service.add(token, w.aman, meat.id, 'Aman')
  assert.ok(added.ok, 'added')
  const line = added.value.cart.items.find(i => i.dish_id === meat.id)!
  assert.deepEqual(line.added.map(a => [a.name, a.quantity]), [['Aman', 1]], 'attributed to the guest')
  const cart = await w.commerce.viewCart(w.host, {})
  assert.ok(cart.ok)
  const item = cart.value.items.find(i => i.dish_id === meat.id)!
  assert.equal(item.allowed, true)
  assert.equal(item.guest_diet, true, 'marked as held to a guest’s diet, so no page claims it fits the host’s')
  assert.equal(cart.value.checkout_blocked, false)
  const preview = await w.checkout.previewOrder(w.host, {})
  assert.ok(preview.ok, 'the host reviews the whole group order as usual')
  assert.equal(preview.value.total, vegPlain.price + meat.price)
})

test('R59 each person’s own diet still applies: a veg guest and the host cannot add the non-veg dish', async () => {
  const w = world()
  const token = await opened(w)
  const riyaView = await w.service.view(token, w.riya)
  assert.ok(riyaView.ok)
  assert.equal(riyaView.value.menu.find(d => d.id === meat.id)?.blocked, 'Not in your diet.')
  const riya = await w.service.add(token, w.riya, meat.id, 'Riya')
  assert.ok(!riya.ok && riya.message === 'Not in your diet.')
  const hostView = await w.service.view(token, w.host)
  assert.ok(hostView.ok)
  assert.ok(hostView.value.menu.find(d => d.id === meat.id)?.blocked, 'the host’s own menu keeps the host’s diet')
  assert.ok(!(await w.service.add(token, w.host, meat.id, 'Host')).ok)
  assert.ok(!(await w.commerce.addToCart(w.host, {dish_id:meat.id, quantity:1, mode:'add'})).ok, 'nor through chat or MCP')
})

test('R59 the host cannot top up a guest’s non-veg line, but can lower or remove it', async () => {
  const w = world()
  const token = await opened(w)
  assert.ok((await w.service.add(token, w.aman, meat.id, 'Aman')).ok)
  const set = async (quantity:number) => {
    const cart = await w.commerce.viewCart(w.host, {})
    assert.ok(cart.ok)
    return w.commerce.addToCart(w.host, {dish_id:meat.id, quantity, mode:'set', expected_version:cart.value.version})
  }
  const more = await set(2)
  assert.ok(!more.ok && more.error.code === 'DIET_CONFLICT', 'a portion the guest did not add is the host’s, held to the host’s diet')
  assert.ok((await w.service.add(token, w.aman, meat.id, 'Aman')).ok, 'the guest can add a second portion')
  assert.ok((await set(1)).ok, 'lowering is fine')
  assert.ok((await set(0)).ok, 'removing is fine')
})

test('R59 the host’s allergens still apply to every guest dish, and the reason stays private', async () => {
  const w = world()
  const token = await opened(w)
  const seen = await w.service.view(token, w.aman)
  assert.ok(seen.ok)
  const shown = seen.value.menu.find(d => d.id === meatTagged.id)?.blocked
  assert.equal(shown, 'Not available for this order (the host’s profile rules it out).')
  assert.ok(!shown?.includes(hostAllergen.replaceAll('_', ' ')), 'the host’s allergy is not shown to guests')
  const add = await w.service.add(token, w.aman, meatTagged.id, 'Aman')
  assert.ok(!add.ok, 'blocked by the host’s allergen rule')
  assert.ok((await w.groups.items((await w.groups.rows.at(-1))!.digest)).every(i => i.dishId !== meatTagged.id), 'nothing recorded')
})

test('R59 once the group is closed the waiver ends and the host’s diet applies again (fails closed)', async () => {
  const w = world()
  const token = await opened(w)
  assert.ok((await w.service.add(token, w.aman, meat.id, 'Aman')).ok)
  await w.groups.close(w.host.userId, new Date())
  const cart = await w.commerce.viewCart(w.host, {})
  assert.ok(cart.ok)
  assert.equal(cart.value.items.find(i => i.dish_id === meat.id)?.allowed, false)
  assert.equal(cart.value.checkout_blocked, true)
})

test('R59 guestDietWaived: only a known line quantity, fully covered by guests’ portions', () => {
  const host = user('h', {diet:'veg', guestPortions:{[meat.id]:2}})
  assert.equal(guestDietWaived(host, meat, undefined), false, 'menus and search keep the host’s diet')
  assert.equal(guestDietWaived(host, meat, 2), true)
  assert.equal(guestDietWaived(host, meat, 3), false)
  assert.equal(guestDietWaived(host, meat, 3, 1), true, 'a guest portion being added now')
  assert.equal(guestDietWaived(user('h2', {diet:'veg'}), meat, 1), false, 'no group, no waiver')
  assert.equal(guestDietWaived(user('h3', {diet:'veg', guestPortions:{[meat.id]:-5}}), meat, 0), false)
})
