// R33 regression: ordinary menu questions are answered, a genuinely unclear request gets a clarifying question, and
// real restrictions keep their hard hold. Vitest (https://vitest.dev/guide/, v5 as pinned in package.json); runs
// under `vitest run` with vitest.config.ts. Real controller, chat handler, MCP registry and domain over the v1
// catalogue; the deterministic local planner stands in for the LLM. Synthetic user, in-memory repo, no orders.
import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'
import {createChat} from '../../src/agent/chat.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import {limits, nothingToAvoid, restrict} from '../../src/agent/safety.ts'
import type {Cart, Event, GenieModel, Tools} from '../../src/agent/contract.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const origin = 'http://genie.test'

function world() {
  const base = read('src/domain/examples/slice1.json').fixture_users.u_example
  // Matches the reported profile: saved vegetarian diet, ₹500 default budget, no saved allergens.
  const user = {...base, userId:'r33-veg', diet:'veg', allergens:[], unrecognizedAllergens:[], budget:500} as UserContext
  const repo = makeMemoryRepo({users:[user], restaurants:read('twiggy_genie_v1/restaurants.json'), dishes:read('twiggy_genie_v1/dishes.json')})
  let seq = 0
  const registry = createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo, {now:() => new Date('2026-12-24T10:00:00Z')}, () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'))})
  const calls:{name:string, args:Record<string, unknown>}[] = []
  const seen:string[] = []
  const planner = createLocalPlanner()
  const model:GenieModel = {async decide(input, signal) { seen.push(input.message); return planner.decide(input, signal) }}
  const tools:Tools & {close():Promise<void>} = {checkout:true, async close() {},
    async call(name, args) { calls.push({name, args}); const r = await registry.call(user, name as never, args ?? {}); return {isError:r!.isError, data:r!.structuredContent} }}
  const chat = createChat({origin, model, session:async () => ({key:'r33', profileVersion:user.profileVersion, expires:Date.now() + 3600e3, open:async () => tools})})
  let cursor = ''
  async function say(message:string) {
    const before = calls.length
    const r = await chat(new Request(origin + '/api/chat', {method:'POST', headers:{origin, 'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({message, cursor})}))
    expect(r.status).toBe(200)
    const events = (await r.text()).split('\n').filter(Boolean).map(l => JSON.parse(l) as Event)
    const done = events.find(e => e.type === 'done')
    if (done?.type === 'done') cursor = done.cursor
    const carts = events.flatMap(e => e.type === 'cart' && e.cart ? [e.cart] : [])
    const choices = events.flatMap(e => e.type === 'choices' ? [e.choices] : []).at(-1) ?? []
    return {text:events.flatMap(e => e.type === 'text' ? [e.text] : []).join(' '), cart:carts.at(-1) as Cart, choices,
      tools:calls.slice(before).map(c => c.name), writes:calls.slice(before).filter(c => c.name === 'add_to_cart' || c.name === 'place_order')}
  }
  return {say, seen, calls}
}

const pauseText = /paused ordering|can’t check that requirement|couldn’t verify/i

describe('R33 · parser: ordinary conversational questions are not treated as restrictions', () => {
  const cases:[string, {cap?:number, veg?:boolean}][] = [
    ['im hungry what are available on the menu', {}],
    ['Hi, I\'m hungry. What vegetarian dishes do you have under ₹300?', {cap:299, veg:true}],
    ['What vegetarian dishes do you have under ₹300?', {cap:299, veg:true}],
    ['what do you have', {}], ['what\'s on the menu today', {}], ['do you have paneer', {}],
    ['is there any biryani', {}], ['what dishes are there under 250', {cap:249}], ['tell me what you have', {}],
    ['can you suggest something for dinner', {}], ['which restaurants are open near me', {}],
  ]
  test.each(cases)('%s', (text, want) => {
    const l = limits()
    restrict(l, text)
    expect(l.hold).toBe(false)
    expect(l.unclear).toBeUndefined()
    expect(l.allergens.size).toBe(0)
    expect(l.cap).toBe(want.cap)
    expect(l.diets.has('veg')).toBe(!!want.veg)
  })
})

describe('R33 · parser: genuine restrictions keep a hard hold or a chat allergen', () => {
  const held = ['i am diabetic what do you have', 'do you have vegan dishes', 'what is available without onion', 'is there anything halal',
    'do you have low sodium food', 'what do you have that is keto', 'i don\'t eat garlic', 'no onion please', 'what\'s available for a celiac',
    'is there something lactose friendly', 'i\'m pregnant what can i eat', 'i avoid pork', 'what do you have that is sugar free']
  test.each(held)('hard hold: %s', text => {
    const l = limits()
    restrict(l, text)
    expect(l.hold).toBe(true)
    expect(l.unclear).toBeUndefined()
    expect(l.foodQuery).toBeUndefined()
  })
  const tagged:[string, string][] = [['hi, i\'m allergic to peanuts', 'peanut'], ['are the dishes gluten free', 'gluten'],
    ['i can\'t eat dairy, what do you have', 'dairy'], ['my son has a nut allergy', 'tree_nut'], ['no egg in my food', 'egg']]
  test.each(tagged)('chat allergen or hold: %s', (text, allergen) => {
    const l = limits()
    restrict(l, text)
    expect(l.allergens.has(allergen as never) || l.hold).toBe(true)
    expect(l.unclear).toBeUndefined()
  })
  test('"nothing to avoid" never releases a hard hold and never removes a chat allergen', () => {
    const hard = limits()
    restrict(hard, 'i am diabetic what do you have')
    restrict(hard, 'nothing to avoid')
    expect(hard.hold).toBe(true)
    const allergy = limits()
    restrict(allergy, 'avoid peanuts')
    restrict(allergy, 'no restrictions')
    expect([...allergy.allergens]).toEqual(['peanut'])
    expect(nothingToAvoid('no onion')).toBe(false)
    expect(nothingToAvoid('nothing to avoid')).toBe(true)
  })
})

describe('R33 · chat: after "start new chat" an ordinary menu question is answered', () => {
  test('the reported sequence: an earlier ₹299 search limit does not carry over and the menu question searches instead of pausing', async () => {
    const w = world()
    await w.say('')
    const first = await w.say('Veg biryani under ₹300')
    expect(first.choices.length).toBeGreaterThan(0)
    expect(first.choices.every(c => c.price <= 299)).toBe(true)
    expect(first.cart.restrictions.chat).not.toHaveProperty('cap')
    const reset = await w.say('start new chat')
    expect(reset.text).toMatch(/no longer apply here/)
    expect(reset.cart.restrictions.chat).toMatchObject({unverified:false, diets:[]})
    const menu = await w.say('im hungry what are available on the menu')
    expect(menu.text).not.toMatch(pauseText)
    expect(menu.tools).toContain('search_restaurants')
    expect(menu.cart.restrictions.chat).toMatchObject({unverified:false})
    expect(menu.choices.length).toBeGreaterThan(0)
    // Saved vegetarian profile still applies: every option shown is vegetarian.
    expect(menu.choices.every(c => c.veg === 'veg')).toBe(true)
    expect(menu.text).toMatch(/^Here are \d+ vegetarian options\. Which one would you like\?/)
    expect(menu.writes).toEqual([])
  })

  test.each(['Hi, I\'m hungry. What vegetarian dishes do you have under ₹300?', 'What vegetarian dishes do you have under ₹300?'])(
    'generic vegetarian + budget question: %s', async text => {
      const w = world()
      await w.say('')
      await w.say('start new chat')
      const r = await w.say(text)
      expect(r.text).not.toMatch(pauseText)
      expect(r.cart.restrictions.chat).toMatchObject({unverified:false, diets:['veg']})
      expect(r.cart.budget).toBe(500)
      expect(r.choices.length).toBeGreaterThan(0)
      expect(r.choices.every(c => c.veg === 'veg' && c.price <= 299)).toBe(true)
      expect(r.text).toMatch(/vegetarian options up to ₹299/)
    })
})

describe('R33 · chat: a genuinely unclear request gets a clarifying question', () => {
  test('ask (checkout waits, no hold), then "nothing to avoid" resumes the original request', async () => {
    const w = world()
    await w.say('')
    const ask = await w.say('my grandmother observes ekadashi, show me dosa')
    expect(ask.text).toMatch(/^Before I suggest food: does “grandmother observes ekadashi” mean there’s anything you don’t eat\?/)
    expect(ask.text).toMatch(/reply “nothing to avoid”/)
    expect(ask.text).not.toMatch(/can’t check that requirement/)
    // R34: a question is not a restriction (no "unverified" hold), but checkout waits for the answer.
    expect(ask.cart.restrictions.chat).toMatchObject({unverified:false, clarifyRequest:true})
    expect(ask.cart.blocked).toBe(true)
    expect(ask.tools).toEqual(['view_cart'])
    // Another request while the question is open escalates the question (never the same text); no search or write.
    const again = await w.say('show me dosa')
    expect(again.text).toMatch(/^I still need to check “grandmother observes ekadashi”/)
    expect(again.text).not.toBe(ask.text)
    expect(again.tools).toEqual(['view_cart'])
    // A read-only interjection is answered without dropping the question.
    const help = await w.say('what can you do?')
    expect(help.text).toMatch(/still need your answer about “grandmother observes ekadashi”/)
    expect(help.cart.restrictions.chat.clarifyRequest).toBe(true)
    w.seen.length = 0
    const resumed = await w.say('nothing to avoid')
    expect(w.seen).toEqual(['my grandmother observes ekadashi, show me dosa'])
    expect(resumed.tools).toContain('search_restaurants')
    expect(resumed.cart.restrictions.chat).toMatchObject({unverified:false})
    expect(resumed.cart.restrictions.chat.clarifyRequest).toBeUndefined()
  })

  test('answering with a recognised ingredient applies the menu-tag rule (R46); an unrecognised one becomes a hard hold', async () => {
    const a = world()
    await a.say('')
    await a.say('my grandmother observes ekadashi')
    const peanut = await a.say('avoid peanuts')
    expect(peanut.cart.restrictions.chat.allergens).toEqual(['peanut'])
    expect(peanut.cart.restrictions.chat.unverified).toBe(false)
    expect(peanut.text).toMatch(/^Noted: in this chat I’ll leave out dishes whose menu tags list peanut\./)
    expect(peanut.tools).not.toContain('search_restaurants')
    const b = world()
    await b.say('')
    await b.say('my grandmother observes ekadashi')
    const onion = await b.say('avoid onion')
    expect(onion.cart.restrictions.chat).toMatchObject({unverified:true})
    expect(onion.cart.restrictions.chat.clarifyRequest).toBeUndefined()
    expect(onion.text).toMatch(/can’t check that requirement/)
    const after = await b.say('nothing to avoid')
    expect(after.cart.restrictions.chat.unverified).toBe(true)
  })

  test('a real restriction keeps the hard hold and its explanation; "nothing to avoid" does not release it', async () => {
    const w = world()
    await w.say('')
    const r = await w.say('i am diabetic what do you have')
    expect(r.text).toMatch(/can’t check that requirement against the menu/)
    expect(r.tools).toEqual(['view_cart'])
    const still = await w.say('nothing to avoid')
    expect(still.text).toMatch(/can’t check that requirement/)
    expect(still.cart.restrictions.chat.unverified).toBe(true)
    expect(still.writes).toEqual([])
  })

  test('"nothing to avoid" with nothing pending adds and removes nothing', async () => {
    const w = world()
    await w.say('')
    const r = await w.say('nothing to avoid')
    expect(r.text).toMatch(/^Noted, nothing extra to avoid\. What would you like to eat\?/)
    expect(r.cart.restrictions.chat).toMatchObject({unverified:false, allergens:[], diets:[]})
  })
})

describe('R33 · chat: cart edits say what changed', () => {
  test('add and remove name the dish and the verified total', async () => {
    const w = world()
    await w.say('')
    const list = await w.say('veg biryani under 300')
    expect(list.choices.length).toBeGreaterThan(0)
    const first = list.choices[0]
    const add = await w.say('add 1 ' + first.id)
    expect(add.writes).toHaveLength(1)
    expect(add.text).toBe('Added 1 × ' + first.name + ' (₹' + first.price.toLocaleString('en-IN') + ' each). Your cart total is now ₹' +
      first.price.toLocaleString('en-IN') + ' for 1 item. Say “checkout” when you’re ready to review the order.')
    const removed = await w.say('remove it')
    expect(removed.text).toBe('Removed ' + first.name + '. Your cart is now empty.')
    expect(removed.cart.items).toEqual([])
  })
})

// R33: the local planner's named-restaurant branch ("from <restaurant>"). Restaurant names in the dataset are
// "Word Word N". Search requires every query word to match the dish name, restaurant name or cuisine.
describe('R33 · planner: "from <restaurant>" requests', () => {
  const plan = async (message:string) => (await import('../../src/agent/planner.ts')).plan({message, history:[], cart:[], choices:[]})
  const search = (args:Record<string, unknown>) => ({tool:'search_restaurants', args})
  test.each([
    ['order from Spice House 7, whatever they recommend', search({query:'spice house 7'})],
    ['get me lunch from Grill Co 43 please', search({query:'grill co 43'})],
    ['from urban co 37', search({query:'urban co 37'})],
    ['Anything from Biryani Express 31?', search({query:'biryani express 31'})],
    ['paneer from royal co 19', search({query:'paneer royal co 19'})],
    ['biryani from paradise', search({query:'biryani paradise'})],
    ['something veg from royal co 19 under 300', search({max_price:300, veg_only:true, query:'royal co 19'})],
    ['dinner from chaat house 49 in 30 minutes', search({max_eta_minutes:30, query:'chaat house 49'})],
    ['chinese from royal co 19', search({query:'royal co 19'})],
  ])('names a restaurant: %s', async (message, want) => { expect(await plan(message)).toEqual(want) })
  test.each([
    ['something from the menu', search({})],
    ['what can i get from you', {tool:'clarify', slot:'request'}],
    ['i\'m from mumbai what do you recommend', search({})],
    ['i am from delhi, show me biryani', search({query:'biryani'})],
    ['something from south indian places', search({cuisine:'South Indian'})],
    ['food from r019', {tool:'get_menu', restaurant_id:'R019'}],
  ])('not a restaurant name: %s', async (message, want) => { expect(await plan(message)).toEqual(want) })
})

describe('R33 · chat: a named restaurant goes through every restriction and menu check', () => {
  test('dish + restaurant narrows to that restaurant; the saved vegetarian diet still applies', async () => {
    const w = world()
    await w.say('')
    const r = await w.say('paneer from royal co 19')
    expect(r.choices.length).toBeGreaterThan(0)
    expect(r.choices.every(c => c.restaurant === 'R019' && /paneer/i.test(c.name) && c.veg === 'veg')).toBe(true)
  })
  test('a price in the message still caps prices for a named restaurant', async () => {
    const w = world()
    await w.say('')
    const r = await w.say('something from royal co 19 under 250')
    expect(r.choices.length).toBeGreaterThan(0)
    expect(r.choices.every(c => c.price <= 249 && c.restaurant === 'R019')).toBe(true)
  })
  test('a closed restaurant is not offered', async () => {
    const w = world()
    await w.say('')
    const r = await w.say('something from spice junction 13')
    expect(r.choices.some(c => c.restaurant === 'R013')).toBe(false)
    expect(r.text).toMatch(/^“spice junction 13” isn’t on any open menu near you/)
    expect(r.writes).toEqual([])
  })
  test.each([
    ['anything from royal co 19 without onion', /can’t check that requirement/],
    ['something from royal co 19, i am diabetic', /can’t check that requirement/],
  ])('a restriction in the same message still pauses before any search: %s', async (message, reply) => {
    const w = world()
    await w.say('')
    const r = await w.say(message)
    expect(r.text).toMatch(reply)
    expect(r.tools).not.toContain('search_restaurants')
    expect(r.choices).toEqual([])
    expect(r.writes).toEqual([])
  })
})
