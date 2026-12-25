// R41: presentation helpers. Internal ids stay in data and commands; the customer sees names and plain wording.
import assert from 'node:assert/strict'
import test from 'node:test'
import {begin, commandLabel, empty, friendly, groupRows, stepText, STEP_TEXT, type Row} from '../../app/(genie)/genie/view.ts'

const id = '3f2b6c1e-9a4d-4e2b-8c7a-1d2e3f4a5b6c'

test('friendly removes order UUIDs and dish/restaurant codes from Genie replies', () => {
  assert.equal(friendly('Order ' + id + ' placed for ₹415. Arriving in about 35 min.'), 'Order placed for ₹415. Arriving in about 35 min.')
  assert.equal(friendly('Order ' + id + ' from Meghana Foods is PREPARING.'), 'Your order from Meghana Foods is PREPARING.')
  assert.equal(friendly('Your last order (' + id + ') from Meghana Foods'), 'Your last order from Meghana Foods')
  assert.equal(friendly('Your usual: Paneer Tikka (D0801), Dal (D0802) from Spice Hub (R033).'), 'Your usual: Paneer Tikka, Dal from Spice Hub.')
  // Text without ids is unchanged, and an id the user typed in lower case is left alone.
  assert.equal(friendly('Added 2 × Dal Makhani.'), 'Added 2 × Dal Makhani.')
  assert.equal(friendly('track order ' + id), 'track order ' + id)
})

test('commandLabel names the dish a button acted on and keeps unknown commands unlabelled', () => {
  const names = new Map([['D0801', 'Dal Makhani']])
  assert.equal(commandLabel('add 1 D0801', names), 'Add Dal Makhani')
  assert.equal(commandLabel('set D0801 to 3', names), 'Dal Makhani × 3')
  assert.equal(commandLabel('remove d0801', names), 'Remove Dal Makhani')
  assert.equal(commandLabel('add 1 D0999', names), undefined)
  assert.equal(commandLabel('use order history', names), 'Turn on order history')
  assert.equal(commandLabel('stop using order history', names), 'Turn off order history')
  assert.equal(commandLabel('something spicy', names), undefined)
})

test('begin keeps the exact command text and stores a label only when it differs', () => {
  const shown = begin(begin(empty, 'add 1 D0801', 'Add Dal Makhani'), 'checkout', 'checkout')
  assert.deepEqual(shown.rows, [{type:'user', text:'add 1 D0801', label:'Add Dal Makhani'}, {type:'user', text:'checkout'}])
})

test('groupRows folds consecutive tool steps into one activity block', () => {
  const rows:Row[] = [{type:'user', text:'paneer'}, {type:'trace', tool:'search_restaurants', status:'ok'},
    {type:'trace', tool:'view_cart', status:'ok'}, {type:'text', text:'Here are options'}, {type:'trace', tool:'add_to_cart', status:'calling'}]
  const items = groupRows(rows)
  assert.deepEqual(items.map(i => i.kind), ['row', 'activity', 'row', 'activity'])
  const first = items[1]
  assert.ok(first.kind === 'activity')
  assert.deepEqual(first.steps.map(stepText), ['Searched restaurants', 'Checked your cart'])
})

test('stepText has wording for all eight MCP tools and every status', () => {
  assert.equal(Object.keys(STEP_TEXT).length, 8)
  assert.equal(stepText({type:'trace', tool:'place_order', status:'calling'}), 'Placing your order')
  assert.equal(stepText({type:'trace', tool:'place_order', status:'refused'}), 'Order not placed')
  assert.equal(stepText({type:'trace', tool:'cancel_order', status:'unknown'}), 'Cancelling the order: not confirmed')
})
