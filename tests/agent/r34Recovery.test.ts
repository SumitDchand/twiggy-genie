// R34 regression: the recurring "false pause", unexpected input and recovery, read-only interjections, the atomic
// milder swap, filters, generic tracking and restaurant-scoped "usual". Vitest (https://vitest.dev/guide/). Real
// controller, chat handler, MCP registry and domain over the v1 catalogue; the deterministic local planner stands in
// for the LLM. Synthetic user, in-memory repository; orders are simulated by the in-memory checkout service.
// Recovery design (docs/conversation-recovery.md): an unknown or out-of-scope intent gets an escalating reprompt (Google
// Conversation Design "Errors": rapid reprompt, then options, then exits); generic interjections (help, greeting,
// tracking) are answered without dropping the open task (Rasa "Handling Unexpected Input"); only a dietary, allergy,
// health, personal-data or unparseable signal is a hold, and no model confidence score is consulted.
import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'
import {createChat} from '../../src/agent/chat.ts'
import {mealFor} from '../../src/agent/genie.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import {limits, restrict} from '../../src/agent/safety.ts'
import type {Cart, Event, GenieModel, Tools} from '../../src/agent/contract.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import type {WeatherSource} from '../../src/agent/weather.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const origin = 'http://genie.test'

function world(budget = 500, weather?:WeatherSource, orderPlaced?:(userId:string) => Promise<void>) {
  const base = read('src/domain/examples/slice1.json').fixture_users.u_example
  // Matches the reported profile: saved vegetarian diet, ₹500 default budget, no saved allergens.
  const user = {...base, userId:'r34-veg', diet:'veg', allergens:[], unrecognizedAllergens:[], budget} as UserContext
  const repo = makeMemoryRepo({users:[user], restaurants:read('twiggy_genie_v1/restaurants.json'), dishes:read('twiggy_genie_v1/dishes.json')})
  let seq = 0
  const registry = createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo, {now:() => new Date()}, () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'))})
  const calls:{name:string, args:Record<string, unknown>}[] = []
  const seen:string[] = []
  const planner = createLocalPlanner()
  const model:GenieModel = {async decide(input, signal) { seen.push(input.message); return planner.decide(input, signal) }}
  const tools:Tools & {close():Promise<void>} = {checkout:true, async close() {},
    async call(name, args) { calls.push({name, args}); const r = await registry.call(user, name as never, args ?? {}); return {isError:r!.isError, data:r!.structuredContent} }}
  const chat = createChat({origin, model, ...(weather ? {weather} : {}), ...(orderPlaced ? {orderPlaced} : {}),
    session:async () => ({key:'r34', profileVersion:user.profileVersion, expires:Date.now() + 3600e3, city:user.city, userId:user.userId, open:async () => tools})})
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
const holdText = /can’t check that requirement against the menu/

async function ordered(w:ReturnType<typeof world>, dish = 'paneer butter masala') {
  await w.say(dish)
  await w.say('add the first one')
  await w.say('checkout')
  const placed = await w.say('yes')
  expect(placed.text).toMatch(/^Order [0-9a-f-]{36} placed for ₹/)
  return /Order ([0-9a-f-]{36})/.exec(placed.text)![1]
}

describe('R34 · live leads from 24 Dec no longer hit an unrelated hold', () => {
  test('budget change and quantity in one message, then a milder swap by name, applied in one write', async () => {
    const w = world()
    await w.say('')
    await w.say('veg dosa')
    const added = await w.say('add the first one')
    const dish = added.cart.items[0]
    const both = await w.say('Raise my budget to ₹1000 and make it two')
    expect(both.text).toMatch(/^I’ll look up to ₹1,000 for this request\. Your saved budget is ₹500, so an order above it needs one extra confirmation at checkout; to change it, edit Delivery profile\./)
    expect(both.text).toMatch(/Updated .+ to 2\./)
    expect(both.text).not.toMatch(pauseText)
    expect(both.cart.restrictions.chat).not.toHaveProperty('cap')
    expect(both.cart.items).toEqual([expect.objectContaining({dish_id:dish.dish_id, quantity:2})])
    const offer = await w.say('Swap the dosa for something less spicy')
    expect(offer.text).toMatch(/^Milder options than .+ \(spice \d\/5\): 1\. /)
    expect(offer.text).toMatch(/keeping 2 portions/)
    expect(offer.writes).toEqual([])
    expect(offer.choices.length).toBeGreaterThan(0)
    const pick = offer.choices[0]
    const swapped = await w.say('the first one')
    expect(swapped.text).toMatch(/^Swapped .+ for 2 × /)
    expect(swapped.writes).toEqual([{name:'add_to_cart', args:expect.objectContaining({dish_id:pick.id, quantity:2, mode:'add', replace_dish_id:dish.dish_id})}])
    expect(swapped.cart.items).toEqual([expect.objectContaining({dish_id:pick.id, quantity:2})])
    expect(swapped.cart.version).toBe(both.cart.version + 1)
  })

  test('a swap for a dish not in the cart, or with an empty cart, asks instead of guessing', async () => {
    const w = world()
    await w.say('')
    expect((await w.say('swap the dosa for something milder')).text).toMatch(/cart is empty/)
    await w.say('paneer butter masala')
    await w.say('add the first one')
    const unmatched = await w.say('swap the pizza for something less spicy')
    expect(unmatched.text).toMatch(/^Which dish should I swap for something milder: /)
    expect(unmatched.writes).toEqual([])
  })

  test.each([
    ['Chinese restaurants', /from \d+ Chinese restaurants?: /, {cuisine:'Chinese'}],
    ['restaurants rated above 4.5', /rated 4\.5\+: /, {min_rating:4.5}],
    ['South Indian rated 4+', /South Indian restaurants? rated 4\+: /, {cuisine:'South Indian', min_rating:4}],
    ['show me 4 star and above dosa', /rated 4\+: /, {min_rating:4}],
  ])('restaurant filter "%s" searches with its filters and names the restaurants', async (text, reply, args) => {
    const w = world()
    await w.say('')
    const r = await w.say(text)
    expect(r.text).not.toMatch(pauseText)
    expect(r.text).toMatch(reply)
    expect(r.choices.length).toBeGreaterThan(0)
    const search = w.calls.filter(c => c.name === 'search_restaurants').at(-1)!
    expect(search.args).toMatchObject(args)
  })

  // R39: this user is in Bengaluru, which has no biryani. The only "biryani" there is a dessert shop's name (Biryani
  // Express 31); that name must not answer the request with Rasmalai. The reply says so and offers savoury dishes.
  test('"show me 4 star and above biryani" where no menu has biryani: says so, and no dessert shop stands in', async () => {
    const w = world()
    await w.say('')
    const r = await w.say('show me 4 star and above biryani')
    expect(r.text).not.toMatch(pauseText)
    expect(r.text).toMatch(/^“biryani” isn’t on any open menu near you/)
    expect(r.choices.length).toBeGreaterThan(0)
    expect(r.choices.some(c => /biryani express/i.test(c.restaurant) || /rasmalai|gulab|kulfi|halwa/i.test(c.name))).toBe(false)
  })

  test('generic tracking, explicit tracking, last order and Hinglish tracking answer from the server', async () => {
    const w = world()
    await w.say('')
    expect((await w.say('Where is my order?')).text).toMatch(/^I don’t have a recent order in this chat/)
    const id = await ordered(w)
    for (const text of ['Where is my order?', 'track my order', 'order status', 'mera order kahan hai', 'track ' + id]) {
      const r = await w.say(text)
      expect(r.text, text).toMatch(new RegExp('^Order ' + id + ' from .+ is placed\\. Estimated delivery in about \\d+ min \\(simulated\\)\\.'))
      expect(r.tools, text).toContain('track_order')
    }
    const last = await w.say('What did I order last?')
    expect(last.text).toMatch(new RegExp('^Your last order \\(' + id + '\\) from .+ was 1 × Paneer Butter Masala for ₹'))
  })

  test('tracking and last order still answer while ordering is held, without releasing the hold', async () => {
    const w = world()
    await w.say('')
    const id = await ordered(w)
    expect((await w.say('no onion please')).text).toMatch(holdText)
    const track = await w.say('where is my order?')
    expect(track.text).toMatch(new RegExp('^Order ' + id))
    expect(track.cart.restrictions.chat.unverified).toBe(true)
    expect((await w.say('what did I order last?')).text).toMatch(/^Your last order/)
    const help = await w.say('hello')
    expect(help.text).toMatch(/Ordering is paused in this chat/)
    expect((await w.say('paneer')).text).toMatch(holdText)
  })

  test('an order id this account cannot see is a plain lookup miss, not a cart refusal (track and cancel)', async () => {
    const w = world()
    await w.say('')
    // NOT_FOUND covers both a missing order and another user's order (src/domain/checkout.ts), so nothing leaks.
    const unknown = '11111111-2222-4333-8444-555555555555'
    for (const text of ['track ' + unknown, 'cancel ' + unknown]) {
      const r = await w.say(text)
      expect(r.text, text).toBe('I can’t find order ' + unknown + ' on your account. Check the ID in your confirmation, or say “where is my order?” for your latest one.')
      expect(r.tools, text).toContain('track_order')
      expect(r.writes).toEqual([])
    }
  })

  test('restaurant-scoped usual from opted-in history: offered, never added; unknown restaurant is said plainly', async () => {
    const w = world()
    await w.say('')
    await w.say('use order history')
    await ordered(w)
    const once = await w.say('what is my usual?')
    expect(once.text).toMatch(/^I don’t see a clear repeat yet: a usual needs the same dish in at least two/)
    expect(once.choices).toEqual([])
    await ordered(w)
    const usual = await w.say('what is my usual?')
    expect(usual.text).toMatch(/^Your usual is Paneer Butter Masala \(D\d{4}\), ₹\d+: it was in 2 orders out of your last 2\./)
    expect(usual.choices).toHaveLength(1)
    expect(usual.writes).toEqual([])
    const restaurant = /Order [0-9a-f-]{36} from (.+?) is/.exec((await w.say('order status')).text)![1]
    const scoped = await w.say('my usual from ' + restaurant)
    expect(scoped.text).toMatch(new RegExp('^Your usual from ' + restaurant + ' is Paneer Butter Masala'))
    expect((await w.say('my usual from nowhere special')).text).toMatch(/^I don’t see an order from “nowhere special”/)
  })
})

describe('R34 · unexpected input gets graceful, escalating recovery (no hold, no loop)', () => {
  test('greetings, thanks, help and out-of-scope requests get direct answers and keep the cart', async () => {
    const w = world()
    await w.say('')
    await w.say('paneer butter masala')
    await w.say('add the first one')
    expect((await w.say('hello')).text).toMatch(/^Hi! I can help you:\n• Find food[\s\S]*\nYour cart: 1 item, ₹[\d,]+\. What would you like to do next\?$/)
    expect((await w.say('thanks!')).text).toMatch(/^You’re welcome! Say “checkout”/)
    expect((await w.say('can you help me?')).text).toMatch(/^I can help you:\n• Find food/)
    expect((await w.say('tell me a joke')).text).toMatch(/^I can only help with Twiggy food orders/)
    for (const t of ['hello', 'thanks!', 'can you help me?', 'tell me a joke']) {
      const r = await w.say(t)
      expect(r.text).not.toMatch(pauseText)
      expect(r.writes).toEqual([])
      expect(r.cart.blocked).toBe(false)
    }
  })

  test('unknown words escalate: reprompt, then options, then exits; never the same text twice; then recovers', async () => {
    const w = world()
    await w.say('')
    const texts = []
    for (let i = 0; i < 3; i++) texts.push((await w.say('asdf qwer zxcv uiop')).text)
    expect(texts[0]).toMatch(/^Sorry, I didn’t catch “asdf qwer zxcv”\. Could you say it another way\?/)
    expect(texts[1]).toMatch(/^I’m still not sure what you need\. I can help you:\n/)
    expect(texts[2]).toMatch(/start new chat/)
    expect(new Set(texts).size).toBe(3)
    const back = await w.say('veg biryani under 300')
    expect(back.choices.length).toBeGreaterThan(0)
    expect(back.cart.blocked).toBe(false)
    // The counter resets after a successful turn.
    expect((await w.say('asdf qwer zxcv uiop')).text).toMatch(/^Sorry, I didn’t catch/)
  })

  test('a vague request gets the open question first, then escalates instead of repeating', async () => {
    const w = world()
    await w.say('')
    const a = await w.say('something')
    const b = await w.say('something')
    expect(a.text).toMatch(/^What are you in the mood for\?/)
    expect(b.text).not.toBe(a.text)
    expect((await w.say('i am hungry')).text).not.toMatch(pauseText)
  })

  test('food for a child, "something cheap" and "something mild" get a focused question or mild options', async () => {
    const w = world()
    await w.say('')
    const kid = await w.say('I want something for my kid')
    expect(kid.text).toMatch(/^Happy to help\. I can’t judge which dishes suit a child/)
    expect(kid.cart.blocked).toBe(false)
    const mild = await w.say('something mild')
    expect(mild.text).toMatch(/^Here are the mildest options I found, lowest menu spice level first/)
    expect(mild.choices.map(c => c.spice)).toEqual([...mild.choices.map(c => c.spice)].sort((a, b) => a - b))
    expect((await w.say('kuch sasta chahiye')).text).toMatch(/^What’s the most you’d like to spend\?/)
    const cap = await w.say('under 200')
    expect(cap.choices.every(c => c.price <= 199)).toBe(true)
    // R57: that ₹199 limited one search only, so "cheap" alone asks again; with a figure it lists the lowest prices first.
    expect((await w.say('kuch sasta chahiye')).text).toMatch(/^What’s the most you’d like to spend\?/)
    const cheap = await w.say('kuch sasta chahiye 200 ke andar')
    expect(cheap.text).toMatch(/^Here are the lowest-priced options within your ₹199 limit, cheapest first/)
    expect(cheap.choices.map(c => c.price)).toEqual([...cheap.choices.map(c => c.price)].sort((a, b) => a - b))
  })

  test('a topic switch during an open question is answered, the question persists, and a correction resumes', async () => {
    const w = world()
    await w.say('')
    const q = await w.say('i am buddhist')
    expect(q.text).toMatch(/^Before I suggest food: does “buddhist” mean/)
    expect(q.cart.restrictions.chat.unverified).toBe(false)
    const track = await w.say('where is my order?')
    expect(track.text).toMatch(/^I don’t have a recent order/)
    expect(track.cart.restrictions.chat.clarifyRequest).toBe(true)
    expect((await w.say('nothing to avoid')).text).toMatch(/^Noted, nothing extra to avoid/)
    const food = await w.say('paneer')
    expect(food.choices.length).toBeGreaterThan(0)
  })

  test('Hinglish budget and quantity commands are understood; no chat-wide limit is kept', async () => {
    const w = world()
    await w.say('')
    expect((await w.say('budget 800 kar do')).text).toBe('I don’t keep a separate spending limit for a chat. Your saved budget is ₹500; to change it, edit Delivery profile. To limit one search, add a price, for example “veg thali under ₹800”.')
    await w.say('paneer butter masala')
    await w.say('add the first one')
    const two = await w.say('do kar do')
    expect(two.text).toMatch(/to 2\./)
    expect(two.writes.length).toBe(1)
  })

  test.each(['mujhe paneer chahiye 300 ke andar', 'mujhe paneer chahiye', 'paneer chahiye 300 ke andar', 'kuch spicy chahiye 300 ke andar'])(
    'Hinglish request "%s" searches for the dish (no "want" echoed as a dish name)', async text => {
      const w = world()
      await w.say('')
      const r = await w.say(text)
      expect(r.text, text).toMatch(/^I found \d+ vegetarian dishes/)
      expect(r.text, text).not.toMatch(/isn’t on any open menu|want/)
      expect(r.choices.length).toBeGreaterThan(0)
      if (text.includes('300')) expect(w.calls.filter(c => c.name === 'search_restaurants').at(-1)!.args.max_price, text).toBe(299)
    })
})

describe('R34 · genuine dietary, allergy, health and privacy signals still hold (regression for real safety holds)', () => {
  test.each(['no onion please', 'I am diabetic, what do you have', 'I cannot eat sesame', 'Please keep sumac out of my food',
    'मुझे मूंगफली से एलर्जी है', 'less oil please', 'show my cart, I live at 12 Synthetic Road flat 4B', 'hold the garlic',
    'I am on a low sodium diet', 'my son is lactose intolerant',
    // Hinglish negation ("nahi chahiye", "mat daalna", "bina") is an avoidance, not a dish name.
    'pyaaz nahi chahiye', 'mujhe paneer chahiye bina pyaaz', 'lahsun mat daalna', 'mujhe onion nahi chahiye 300 ke andar'])('"%s" holds ordering', async text => {
    const w = world()
    await w.say('')
    const r = await w.say(text)
    expect(r.cart.blocked).toBe(true)
    expect(r.cart.restrictions.chat.unverified).toBe(true)
    expect(r.writes).toEqual([])
    const after = await w.say('paneer butter masala')
    expect(after.choices).toEqual([])
    expect(after.writes).toEqual([])
    // "nothing to avoid" never releases a genuine hold.
    expect((await w.say('nothing to avoid')).cart.restrictions.chat.unverified).toBe(true)
  })

  // R46 (D-17): a recognised allergen no longer pauses. It is kept for the chat, and every dish whose tags list it is
  // left out; nothing is added without the once-per-chat yes.
  test.each([['allergic to peanuts', ['peanut']], ['no peanuts', ['peanut']], ['I am allergic to dairy and egg', ['dairy', 'egg']],
    ['mujhe peanut nahi chahiye', ['peanut']]] as const)('recognised allergen "%s" follows the menu-tag rule', async (text, tags) => {
    const w = world()
    await w.say('')
    const r = await w.say(text)
    expect(r.cart.restrictions.chat.allergens).toEqual(tags)
    expect(r.cart.restrictions.chat.unverified).toBe(false)
    const found = await w.say('paneer')
    expect(found.choices.every(c => !c.allergens.some(a => (tags as readonly string[]).includes(a)))).toBe(true)
    expect(found.writes).toEqual([])
  })

  test.each(['Swap the dosa for something less spicy', 'less spicy please', 'out for delivery yet?', 'check out', 'no thanks',
    'no rush', 'hello', 'thanks', 'where is my order?', 'what did I order last?', 'raise my budget to 1000', 'make it two',
    'show me restaurants', 'what can I eat tonight', 'kuch spicy chahiye 300 ke andar', 'track none', 'asdfgh', 'I meant the second one'])(
    'ordinary phrasing "%s" never creates a hold', async text => {
      const w = world()
      await w.say('')
      const r = await w.say(text)
      expect(r.cart.restrictions.chat.unverified, r.text).toBe(false)
      expect(r.text).not.toMatch(pauseText)
    })

  test('parser: an open question is not a hold; only an unrecognised answer becomes one', () => {
    const l = limits()
    restrict(l, 'i am buddhist')
    expect(l.unclear?.words).toBe('buddhist')
    expect(l.hold).toBe(false)
    restrict(l, 'avoid kiwi')
    expect(l.unclear).toBeUndefined()
    expect(l.hold).toBe(true)
  })
})

describe('R34 · browse, order commands and time-of-day suggestions', () => {
  test('"track none" asks for the order id (no dish search); "show me restaurants" and "what can I eat tonight" browse', async () => {
    const w = world()
    await w.say('')
    const none = await w.say('track none')
    expect(none.tools).not.toContain('search_restaurants')
    expect(none.text).toMatch(/order ID/)
    for (const t of ['show me restaurants', 'what can I eat tonight']) {
      const r = await w.say(t)
      expect(r.choices.length, t).toBeGreaterThan(0)
      expect(r.text, t).not.toMatch(pauseText)
    }
  })

  test('meal time is computed in IST and an explicit meal wins', () => {
    const at = (iso:string) => Date.parse(iso)
    expect(mealFor(at('2026-12-24T02:30:00Z'))).toMatchObject({meal:'breakfast', cuisine:'South Indian'}) // 08:00 IST
    expect(mealFor(at('2026-12-24T07:30:00Z'))).toMatchObject({meal:'lunch', cuisine:'North Indian'}) // 13:00 IST
    expect(mealFor(at('2026-12-24T11:30:00Z'))).toMatchObject({meal:'an evening snack', cuisine:'Street Food'}) // 17:00 IST
    expect(mealFor(at('2026-12-24T15:00:00Z'))).toMatchObject({meal:'dinner', cuisine:'Biryani'}) // 20:30 IST
    expect(mealFor(at('2026-12-24T19:30:00Z'))).toMatchObject({meal:'a late-night treat', cuisine:'Desserts'}) // 01:00 IST
    expect(mealFor(at('2026-12-24T19:30:00Z'), 'what should i eat for breakfast')).toMatchObject({meal:'breakfast', named:true})
  })

  test('an open suggestion starts from the meal-time cuisine, says why, and still applies the diet', async () => {
    const w = world()
    await w.say('')
    const before = w.calls.length // the opening sync also probes for starter chips (R39)
    const r = await w.say('what should I eat?')
    const t = mealFor(Date.now(), 'what should i eat')
    // Either the meal-time cuisine had options, or the reply says it fell back to other cuisines.
    expect(r.text).toMatch(new RegExp('^(?:It’s time for ' + t.meal + ' \\(India time\\), so I started with ' + t.cuisine +
      ' dishes|I looked for ' + t.cuisine + ' dishes for ' + t.meal + ' but none fit your limits right now)'))
    expect(r.choices.length).toBeGreaterThan(0)
    expect(r.choices.every(c => c.veg === 'veg')).toBe(true)
    expect(w.calls.slice(before).filter(c => c.name === 'search_restaurants')[0]!.args).toMatchObject({cuisine:t.cuisine, veg_only:true})
  })

  test('R42: live weather for the delivery city can change the starting cuisine, and the reply says so', async () => {
    const asked:string[] = []
    const rain:WeatherSource = async city => { asked.push(city); return {city, kind:'rain', tempC:24} }
    const w = world(500, rain)
    await w.say('')
    const r = await w.say('what should I eat?')
    const t = mealFor(Date.now(), 'what should i eat', {city:'Bengaluru', kind:'rain', tempC:24})
    expect(asked).toContain('Bengaluru')
    expect(r.text).toMatch(t.because
      ? new RegExp('^(?:It’s time for ' + t.meal + ' and it’s raining in Bengaluru right now \\(live weather\\), so I started with Street Food dishes|I looked for Street Food dishes for ' + t.meal + ' because it’s raining in Bengaluru)')
      : new RegExp('^(?:It’s time for ' + t.meal + ' \\(India time\\)|I looked for ' + t.cuisine + ' dishes)'))
    expect(r.choices.every(c => c.veg === 'veg')).toBe(true)
    const n = asked.length
    await w.say('checkout')
    expect(asked.length).toBe(n) // button commands never look up the weather
  })
})

// R43 (bonus X3): a placed order closes the host's group link, so friends cannot add to the next, empty cart.
describe('R43 · placing an order closes the host’s group link', () => {
  test('the hook runs once, only for the turn that placed the order, and its failure never breaks the chat', async () => {
    const closed:string[] = []
    const w = world(2000, undefined, async id => { closed.push(id); throw new Error('no tg_groups table') })
    await w.say('')
    await w.say('paneer butter masala')
    await w.say('add the first one')
    await w.say('checkout')
    expect(closed).toEqual([])
    const placed = await w.say('yes')
    expect(placed.text).toMatch(/^Order [0-9a-f-]{36} placed for ₹/)
    expect(closed).toEqual(['r34-veg'])
    const after = await w.say('track my order')
    expect(after.text).not.toMatch(/Connection interrupted/)
    expect(closed).toEqual(['r34-veg'])
  })
})
