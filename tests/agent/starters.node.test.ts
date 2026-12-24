// R39: the first intro chip is a dish this user's city actually serves.
import assert from 'node:assert/strict'
import test from 'node:test'
import {OTHER_STARTERS, starterChips} from '../../src/agent/starters.ts'
import {readChat} from '../../src/agent/availability.ts'
import {fixture} from './fixture.ts'
import type {Tools} from '../../src/agent/contract.ts'

const dish = (name: string, allowed = true) => ({id: 'D0001', name, price: 120, allowed})
function tools(menu: Record<string, {name: string, is_open?: boolean, dishes: {name: string, allowed: boolean}[]}[]>, fail: string[] = []): Tools & {asked: string[]} {
  const asked: string[] = []
  return {asked, checkout: false, async call(name, args) {
    assert.equal(name, 'search_restaurants')
    assert.equal(args.veg_only, true)
    assert.equal(args.max_price, 300)
    const q = String(args.query)
    asked.push(q)
    if (fail.includes(q)) return {isError: true, data: {error: {code: 'INTERNAL'}}}
    return {isError: false, data: {restaurants: (menu[q] ?? []).map((r, i) => ({id: 'R' + i, name: r.name, is_open: r.is_open ?? true, top_dishes: r.dishes}))}}
  }}
}

test('R39 starters: a Bengaluru-like city (biryani only in a dessert shop’s name) gets pav bhaji first', async () => {
  const t = tools({
    'biryani': [{name: 'Biryani Express 31', dishes: [dish('Rasmalai (Large)')]}],
    'pav bhaji': [{name: 'Chaat Hub 1', dishes: [dish('Pav Bhaji')]}],
  })
  assert.deepEqual(await starterChips(t), ['Pav bhaji under ₹300', ...OTHER_STARTERS])
  assert.deepEqual(t.asked, ['biryani', 'pav bhaji'])
})

test('R39 starters: a city with veg biryani on an open menu keeps the biryani chip, with one search', async () => {
  const t = tools({'biryani': [{name: 'Royal Corner 4', dishes: [dish('Veg Dum Biryani')]}]})
  assert.deepEqual(await starterChips(t), ['Veg biryani under ₹300', ...OTHER_STARTERS])
  assert.deepEqual(t.asked, ['biryani'])
})

test('R39 starters: closed restaurants, blocked dishes and failed searches never produce a food chip', async () => {
  const t = tools({
    'biryani': [{name: 'Royal Corner 4', is_open: false, dishes: [dish('Veg Dum Biryani')]}],
    'pav bhaji': [{name: 'Chaat Hub 1', dishes: [dish('Pav Bhaji', false)]}],
  }, ['dosa', 'fried rice'])
  assert.deepEqual(await starterChips(t), [...OTHER_STARTERS])
})

test('R39 starters: the browser accepts only known starter labels', async () => {
  const f = fixture(1)
  const cart = (await f.send('')).find(e => e.type === 'cart')
  assert.ok(cart)
  const done = {type: 'done', cursor: 'c', model: true, checkout: true, useHistory: false}
  const read = (starters: unknown) => readChat(new Response([cart, {...done, starters}].map(e => JSON.stringify(e) + '\n').join('')), () => {})
  assert.equal((await read(['Pav bhaji under ₹300', 'Show my cart'])).kind, 'ready')
  for (const bad of [['Order 10 biryanis now'], ['Show my cart', 'Show my cart'], ['a', 'b', 'c', 'd', 'e'], 'Show my cart'])
    assert.notEqual((await read(bad)).kind, 'ready', JSON.stringify(bad))
})
