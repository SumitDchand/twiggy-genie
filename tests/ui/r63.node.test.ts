// R63: the cart's + and − and the budget's Apply leave the conversation as it is. Pure helpers only; synthetic carts.
import assert from 'node:assert/strict'
import test from 'node:test'
import {reviewState} from '../../app/(genie)/genie/review.ts'
import {calmTurn, cartNotes, cartSaid, holds, type Shown, type Update} from '../../app/(genie)/genie/view.ts'
import type {Availability} from '../../src/agent/availability.ts'
import type {Cart, Summary} from '../../src/agent/contract.ts'

const line = (dish_id:string, quantity:number, price = 138) => ({dish_id, name:'Pav Bhaji (Special)', quantity, unit_price:price, line_total:price * quantity})
const cartOf = (quantity:number, budget = 500):Cart => {
  const items = quantity ? [line('D2716', quantity)] : []
  return {version:quantity + 1, items, total:items.reduce((s, i) => s + i.line_total, 0), blocked:false, budget,
    restrictions:{saved:{diet:'veg', allergens:[], unknown:false, acknowledged:false}, chat:{diets:[], allergens:[], unverified:false}, blockedItems:[]}}
}
const ready = (next:string[] = ['Checkout', 'Show my cart']):Availability =>
  ({kind:'ready', ready:{type:'done', cursor:'c2', model:true, checkout:true, useHistory:false, next}})
const setTo = (quantity:number):Update[] => [
  {type:'trace', tool:'view_cart', status:'calling'}, {type:'trace', tool:'view_cart', status:'ok'},
  {type:'trace', tool:'add_to_cart', status:'calling'}, {type:'trace', tool:'add_to_cart', status:'ok'},
  {type:'cart', cart:cartOf(quantity)}, {type:'text', text:'Updated Pav Bhaji (Special) to ' + quantity + '.'}]

test('R63 calm turn: a cart change that did what was asked stays out of the chat', () => {
  assert.equal(calmTurn(setTo(3), ready(), holds('D2716', 3)), true)
  assert.equal(calmTurn(setTo(0), ready(), holds('D2716', 0)), true, 'a removal')
  assert.equal(calmTurn([{type:'trace', tool:'view_cart', status:'ok'}, {type:'cart', cart:cartOf(2)}], ready(), null), true, 'a read-only resync')
})

test('R63 calm turn: anything that needs the person is shown like a typed message', () => {
  assert.equal(calmTurn(setTo(3), ready(['Yes', 'No']), holds('D2716', 3)), false, 'an approval waiting for yes or no (the per-chat allergy question)')
  assert.equal(calmTurn(setTo(2), ready(), holds('D2716', 3)), false, 'the server kept another quantity')
  const refused:Update[] = [{type:'trace', tool:'add_to_cart', status:'refused'}, {type:'cart', cart:cartOf(2)}, {type:'text', text:'That dish can’t be added.'}]
  assert.equal(calmTurn(refused, ready(), holds('D2716', 2)), false, 'a refused tool call')
  assert.equal(calmTurn([{type:'trace', tool:'add_to_cart', status:'unknown'}, {type:'cart', cart:cartOf(3)}], ready(), holds('D2716', 3)), false, 'an unconfirmed tool call')
  assert.equal(calmTurn([...setTo(3), {type:'choices', choices:[]}], ready(), holds('D2716', 3)), false, 'choices')
  assert.equal(calmTurn(setTo(3), {kind:'service', ready:null}, holds('D2716', 3)), false, 'a failed request')
  assert.equal(calmTurn([{type:'text', text:'Connection interrupted.'}], ready(), holds('D2716', 3)), false, 'no cart came back')
})

test('R63 notes: one line when the cart reaches the budget, none while under it or already over', () => {
  assert.deepEqual(cartNotes(cartOf(2), cartOf(3), false, 'cart'), [], '₹276 → ₹414 of ₹500')
  const [over] = cartNotes(cartOf(3), cartOf(4), false, 'cart')
  assert.equal(over?.type, 'note')
  assert.match(over?.type === 'note' ? over.text : '', /^Your cart is now ₹552, ₹52 over your ₹500 budget\./)
  assert.deepEqual(cartNotes(cartOf(4), cartOf(5), false, 'cart'), [], 'already over: no repeat')
  assert.deepEqual(cartNotes(cartOf(4), cartOf(3), false, 'cart'), [], 'back under: nothing to say')
  assert.deepEqual(cartNotes(cartOf(4), cartOf(4, 3000), false, 'budget'), [], 'a budget change without a review')
})

test('R63 notes: an open review is closed by a cart or budget change, and the review page says which', () => {
  const [cart] = cartNotes(cartOf(2), cartOf(3), true, 'cart')
  const [budget] = cartNotes(cartOf(4), cartOf(4, 3000), true, 'budget')
  assert.ok(cart?.type === 'note' && cart.closes && /cart changed/.test(cart.text))
  assert.ok(budget?.type === 'note' && budget.closes && /budget changed/.test(budget.text))
  const summary:Summary = {items:[line('D2716', 4)], total:552, eta:35, address:'1 Synthetic Road', expires:'2026-12-27T20:10:00Z', reasons:['over_budget' as never]}
  const rows = [{type:'user', text:'checkout', label:'Review order'}, {type:'preview', summary, again:false, checks:null}] as Shown['rows']
  assert.equal(reviewState(rows, 0, cartOf(4), false).kind, 'ready')
  const afterBudget = reviewState([...rows, budget!], 0, cartOf(4, 3000), false)
  assert.equal(afterBudget.kind, 'changed')
  assert.equal(afterBudget.kind === 'changed' && afterBudget.budget, true)
  const afterCart = reviewState([...rows, cart!], 0, cartOf(3), false)
  assert.equal(afterCart.kind === 'changed' && afterCart.budget, undefined)
})

test('R63 status line: what a screen reader hears once the server confirms', () => {
  assert.equal(cartSaid(cartOf(3), 'D2716', 'Pav Bhaji (Special)'), 'Pav Bhaji (Special): 3. Cart total ₹414.')
  assert.equal(cartSaid(cartOf(4), 'D2716', 'Pav Bhaji (Special)'), 'Pav Bhaji (Special): 4. Cart total ₹552. Budget reached.')
  assert.equal(cartSaid(cartOf(0), 'D2716', 'Pav Bhaji (Special)'), 'Pav Bhaji (Special) removed. Your cart is empty.')
})
