// R65 (D-43): Reorder from Orders. "reorder <order id> <quantity> <dish id> …" adds a past order's dishes again, only
// through today's checks, never places anything, and never mixes with a cart that already has items. Vitest; real
// controller, chat handler, MCP registry and domain over the v1 catalogue; the rule planner is counted (never asked).
import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'
import {createChat} from '../../src/agent/chat.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import type {Cart, Event, GenieModel, Tools} from '../../src/agent/contract.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {reorderLines} from '../../app/(genie)/orders/list.ts'
import type {OrderEntry} from '../../src/domain/orders.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const origin = 'http://genie.test'
const restaurants = read('twiggy_genie_v1/restaurants.json'), dishes = read('twiggy_genie_v1/dishes.json')

function world(o:{diet?:string, allergens?:string[], key?:string} = {}) {
  const base = read('src/domain/examples/slice1.json').fixture_users.u_example
  const user = {...base, userId:'r65-' + (o.key ?? 'a'), diet:o.diet ?? 'veg', allergens:o.allergens ?? [], unrecognizedAllergens:[], budget:5000} as UserContext
  const other = {...user, userId:'r65-other'} as UserContext
  const repo = makeMemoryRepo({users:[user, other], restaurants, dishes})
  let seq = 0
  const registry = createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo, {now:() => new Date()}, () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'))})
  const planner = createLocalPlanner()
  const asked = {planner:0}
  const model:GenieModel = {decide:(input, signal) => { asked.planner++; return planner.decide(input, signal) }}
  const calls:{name:string, args:unknown}[] = []
  const tools = (who:UserContext):Tools & {close():Promise<void>} => ({checkout:true, async close() {},
    async call(name, args) { calls.push({name, args}); const r = await registry.call(who, name as never, args ?? {}); return {isError:r!.isError, data:r!.structuredContent} }})
  const chatFor = (who:UserContext) => createChat({origin, model, session:async () => ({key:who.userId, profileVersion:who.profileVersion, expires:Date.now() + 3600e3, city:who.city, userId:who.userId, open:async () => tools(who)})})
  const chats = new Map([[user.userId, chatFor(user)], [other.userId, chatFor(other)]])
  const cursors = new Map<string, string>()
  async function say(message:string, who = user) {
    const before = calls.length
    const r = await chats.get(who.userId)!(new Request(origin + '/api/chat', {method:'POST', headers:{origin, 'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({message, cursor:cursors.get(who.userId) ?? ''})}))
    expect(r.status).toBe(200)
    const events = (await r.text()).split('\n').filter(Boolean).map(l => JSON.parse(l) as Event)
    const done = events.find(e => e.type === 'done')
    if (done?.type === 'done') cursors.set(who.userId, done.cursor)
    return {text:events.flatMap(e => e.type === 'text' ? [e.text] : []).join(' '),
      cart:events.flatMap(e => e.type === 'cart' && e.cart ? [e.cart] : []).at(-1) as Cart | undefined,
      choices:events.flatMap(e => e.type === 'choices' ? [e.choices] : []).at(-1) ?? [],
      writes:calls.slice(before).filter(c => c.name === 'add_to_cart' || c.name === 'place_order').map(c => c.name)}
  }
  /** Place a simulated order: the first result of each search (an allergy question answered yes), or the steps given. */
  async function place(searches:string[], steps:string[] = [], who = user) {
    await say('', who)
    for (const q of searches) {
      await say(q, who)
      const r = await say('add the first one', who)
      if (/Reply yes or no/.test(r.text)) await say('yes', who)
    }
    for (const m of steps) await say(m, who)
    await say('checkout', who)
    const placed = await say('yes', who)
    expect(placed.text).toMatch(/^Order [0-9a-f-]{36} placed for ₹/)
    const id = /Order ([0-9a-f-]{36})/.exec(placed.text)![1]
    const order = (await registry.call(who, 'track_order' as never, {order_id:id}))!.structuredContent as {items:{dish_id:string, name:string, quantity:number}[], restaurant_name:string}
    await say('start new chat', who)
    return {id, order}
  }
  const command = (id:string, lines:{dish_id:string, quantity:number}[]) => 'reorder ' + id + lines.map(l => ' ' + l.quantity + ' ' + l.dish_id).join('')
  /** A committed profile edit (the saved diet changed after the order). */
  const setDiet = (diet:string) => { user.diet = diet as UserContext['diet']; user.profileVersion += 1; repo.setProfile(user) }
  return {say, place, command, asked, user, setDiet}
}

describe('R65 · Reorder adds a past order again, through today’s checks', () => {
  test('a personal order: the same dishes and quantities, at today’s prices; nothing placed; the planner is never asked', async () => {
    const w = world()
    const {id, order} = await place2(w)
    await w.say('')
    const before = w.asked.planner
    const r = await w.say(w.command(id, order.items))
    expect(r.writes).toEqual(order.items.map(() => 'add_to_cart'))
    expect(r.cart!.items.map(i => [i.dish_id, i.quantity])).toEqual(order.items.map(i => [i.dish_id, i.quantity]))
    expect(r.text).toBe('Added your ' + order.restaurant_name + ' order again: ' + order.items.map(i => i.quantity + ' × ' + i.name).join(', ') +
      '. Your cart total is now ₹' + r.cart!.total.toLocaleString('en-IN') + ' at today’s prices. Say “checkout” when you’re ready to review the order.')
    expect(r.writes).not.toContain('place_order')
    expect(w.asked.planner).toBe(before)
  })

  test('with items already in the cart nothing is added', async () => {
    const w = world()
    const {id, order} = await place2(w)
    await w.say('')
    await w.say('veg dosa')
    await w.say('add the first one')
    const r = await w.say(w.command(id, order.items))
    expect(r.text).toMatch(/^Your cart already has items, so I didn’t add anything from that order\./)
    expect(r.writes).toEqual([])
  })

  test('lines that aren’t in the order, or more than was ordered, change nothing', async () => {
    const w = world()
    const {id, order} = await place2(w)
    await w.say('')
    const more = order.items.map((i, n) => ({...i, quantity:n ? i.quantity : i.quantity + 1}))
    expect((await w.say(w.command(id, more))).text).toMatch(/^Those dishes aren’t all in that order/)
    expect((await w.say(w.command(id, [{dish_id:'D2999', quantity:1}]))).writes).toEqual([])
  })

  test('another account’s order is a plain miss, and nothing is added', async () => {
    const w = world()
    const {id, order} = await place2(w)
    await w.say('', w.user)
    const otherUser = {...w.user, userId:'r65-other'} as UserContext
    await w.say('', otherUser)
    const r = await w.say(w.command(id, order.items), otherUser)
    expect(r.text).toBe('I can’t find that order on your account, so I didn’t change your cart.')
    expect(r.writes).toEqual([])
  })

  test('a dish that fails today’s diet check is not added and is named; nothing is written', async () => {
    const w = world({diet:'nonveg', key:'b'})
    await w.say('')
    const shown = await w.say('chicken curry')
    const chicken = shown.choices.find(c => c.veg === 'nonveg')!
    expect(chicken).toBeTruthy()
    await w.say('add 1 ' + chicken.id)
    await w.say('checkout')
    const placed = await w.say('yes')
    const id = /Order ([0-9a-f-]{36}) placed/.exec(placed.text)![1]
    const order = {restaurant_name:chicken.place ?? '', items:[{dish_id:chicken.id, name:chicken.name, quantity:1}]}
    await w.say('start new chat')
    w.setDiet('veg')
    await w.say('')
    const r = await w.say(w.command(id, order.items))
    expect(r.text).toBe('I couldn’t add anything from your ' + (order.restaurant_name || r.text.split('your ')[1].split(' order.')[0]) + ' order. Not added: 1 × ' + order.items[0].name +
      ' (it doesn’t fit your current diet, allergen-tag or time limits, or is no longer on the menu). Ask for the menu to choose something else.')
    expect(r.writes).toEqual([])
  })

  test('with a recognised allergy nothing is added in one step: the dishes are offered, each add asks first', async () => {
    const w = world({allergens:['peanut'], key:'c'})
    const {id, order} = await w.place(['veg dosa'])
    await w.say('')
    const r = await w.say(w.command(id, order.items))
    expect(r.writes).toEqual([])
    expect(r.text).toMatch(/^Your profile lists an allergy, so I won’t add these in one step\./)
    expect(r.choices.map(c => c.id)).toEqual(order.items.map(i => i.dish_id))
    const add = await w.say('add the first one')
    expect(add.text).toMatch(/menu tags don’t list peanut, but tags can’t confirm every ingredient/)
    expect(add.writes).toEqual([])
  })
})

describe('R65 · what the Orders page asks to reorder', () => {
  const entry = (extra:Partial<OrderEntry>):OrderEntry => ({order_id:'o1', restaurant_name:'Chaat Hub 1', items:[
    {dish_id:'D0005', name:'Idli Sambar', quantity:2, unit_price:286, line_total:572}, {dish_id:'D0007', name:'Medu Vada', quantity:1, unit_price:286, line_total:286}],
    type:'personal', active:false, ...extra} as OrderEntry)
  test('a personal order: every line', () => {
    expect(reorderLines(entry({}))).toEqual([{dish_id:'D0005', name:'Idli Sambar', quantity:2}, {dish_id:'D0007', name:'Medu Vada', quantity:1}])
  })
  test('a group order: only the host’s portions', () => {
    const group = {people:[{key:'p0', name:'Host', letter:'H', tone:1, host:true, you:true}, {key:'p1', name:'Asha', letter:'A', tone:2, host:false, you:false}],
      added:{D0005:[{key:'p0', quantity:1}, {key:'p1', quantity:1}], D0007:[{key:'p1', quantity:1}]}} as unknown as OrderEntry['group']
    expect(reorderLines(entry({type:'group', group}))).toEqual([{dish_id:'D0005', name:'Idli Sambar', quantity:1}])
  })
})

/** Two dishes from one search (so both lines are from the same restaurant). */
const place2 = (w:ReturnType<typeof world>) => w.place([], ['veg dosa', 'add the first one', 'add the second one'])
