// Read-only check of the reviewed 1b fixtures. Does not execute the repository suite.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { contractSeed, CONTRACT_CASE_IDS, runCommerceRepoContract } from '../contracts/commerceRepo.contract.ts'
import { ALLERGENS, CITIES, CONTRACT_REVISION, S1_TOOL_NAMES } from '../../src/domain/types.ts'

function json(path: string) {
  return JSON.parse(readFileSync(new URL('../../' + path, import.meta.url), 'utf8'))
}

const restaurants = json('twiggy_genie_v1/restaurants.json')
const dishes = json('twiggy_genie_v1/dishes.json')
const examples = json('src/domain/examples/slice1.json')

test('the contract fixtures are exact organizer rows', () => {
  const seed = contractSeed()
  for (const [source, fixtures] of [[restaurants, seed.restaurants], [dishes, seed.dishes]] as const) {
    assert.ok(fixtures.length > 0)
    for (const fixture of fixtures) {
      const original = source.find((row: {id: string}) => row.id === fixture.id)
      assert.deepEqual(fixture, original, fixture.id)
    }
  }
})

test('the draft uses the supplied labels, four S1 names and a matching revision', () => {
  assert.deepEqual(new Set(restaurants.map((r: {city: string}) => r.city)), new Set(CITIES))
  assert.deepEqual(new Set(dishes.flatMap((d: {allergens: string[]}) => d.allergens)), new Set(ALLERGENS))
  assert.deepEqual(S1_TOOL_NAMES, ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart'])
  assert.equal(examples._meta.contract_revision, CONTRACT_REVISION)
})

test('the shared suite registers each declared case once without touching a database', () => {
  const registered: string[] = []
  runCommerceRepoContract(
    () => { throw new Error('Registration must not instantiate a repository') },
    name => { registered.push(name.split(' ')[0]) },
  )
  assert.ok(registered.length > 0)
  assert.equal(registered.length, new Set(registered).size)
  assert.deepEqual(registered, CONTRACT_CASE_IDS)
})

test('example cart arithmetic matches catalog prices and quantity, including both thresholds', () => {
  const domain = examples.domain_examples
  const prices = new Map<string, number>(dishes.map((d: {id: string, price: number}) => [d.id, d.price]))
  const steps = [...domain.add_to_cart_scenario_u_example.steps, ...domain.add_to_cart_single]
  let checked = 0
  for (const {expect} of steps) {
    if (!expect.ok) continue
    const view = expect.value
    let total = 0
    for (const item of view.items) {
      const price = prices.get(item.dish_id)
      assert.ok(price !== undefined)
      assert.equal(item.unit_price, price)
      assert.equal(item.line_total, price * item.quantity)
      total += item.line_total
    }
    assert.equal(view.subtotal, total)
    assert.equal(view.total, total)
    assert.equal(view.over_budget, total > view.budget)
    assert.equal(view.above_2000, total > 2000)
    checked++
  }
  assert.ok(checked > 0)
})
