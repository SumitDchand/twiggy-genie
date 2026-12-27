// R64 (D-42): greetings and help are short points, then the real cart and one question; a second greeting in the
// same chat does not repeat the list. Vitest; real controller, chat handler, MCP registry and domain over the v1
// catalogue. The planner and the chip writer are counted, so the tests show which turns reach a model.
import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'
import {createChat} from '../../src/agent/chat.ts'
import {helpList} from '../../src/agent/genie.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import type {Cart, Event, GenieModel, ModelInput, Proposal, Tools} from '../../src/agent/contract.ts'
import type {GenieSuggester, SuggestTier} from '../../src/agent/suggest.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {replyBlocks} from '../../app/(genie)/genie/view.ts'
import {spoken} from '../../app/(genie)/genie/voice.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const origin = 'http://genie.test'

function world(o:{checkout?:boolean, chips?:SuggestTier, script?:(input:ModelInput) => Proposal | undefined} = {}) {
  const base = read('src/domain/examples/slice1.json').fixture_users.u_example
  const user = {...base, userId:'r64-veg', diet:'veg', allergens:[], unrecognizedAllergens:[], budget:2000} as UserContext
  const repo = makeMemoryRepo({users:[user], restaurants:read('twiggy_genie_v1/restaurants.json'), dishes:read('twiggy_genie_v1/dishes.json')})
  let seq = 0
  const registry = createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo, {now:() => new Date()}, () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'))})
  const planner = createLocalPlanner()
  const calls = {planner:0, chips:0}
  const model:GenieModel = {
    conversational:!!o.script,
    decide:(input, signal) => { calls.planner++; return Promise.resolve(o.script?.(input) ?? planner.decide(input, signal)) },
  }
  if (o.chips) {
    const level = o.chips
    model.suggester = {tier:() => level, async suggest() { calls.chips++; return ['Surprise me'] }} satisfies GenieSuggester
  }
  const tools:Tools & {close():Promise<void>} = {checkout:o.checkout ?? true, async close() {},
    async call(name, args) { const r = await registry.call(user, name as never, args ?? {}); return {isError:r!.isError, data:r!.structuredContent} }}
  const chat = createChat({origin, model, session:async () => ({key:'r64', profileVersion:user.profileVersion, expires:Date.now() + 3600e3, city:user.city, userId:user.userId, open:async () => tools})})
  let cursor = ''
  async function say(message:string) {
    const r = await chat(new Request(origin + '/api/chat', {method:'POST', headers:{origin, 'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({message, cursor})}))
    expect(r.status).toBe(200)
    const events = (await r.text()).split('\n').filter(Boolean).map(l => JSON.parse(l) as Event)
    const done = events.find(e => e.type === 'done')
    if (done?.type === 'done') cursor = done.cursor
    const cart = events.flatMap(e => e.type === 'cart' && e.cart ? [e.cart] : []).at(-1) as Cart | undefined
    return {text:events.flatMap(e => e.type === 'text' ? [e.text] : []).join(' '), cart}
  }
  return {say, calls}
}

const LIST = 'I can help you:\n• Find food by dish, cuisine or budget\n• Change your cart: add, remove or change quantities\n' +
  '• Check out after you review and confirm the order\n• Track your order or view your last one'

describe('R64 · greetings are short points, then the real cart and one question', () => {
  test('“Hello” shows the points and the empty cart; “Hi there” is short; neither reaches the planner', async () => {
    const w = world({chips:'full'})
    await w.say('')
    const hello = await w.say('Hello')
    expect(hello.text).toBe('Hi! ' + LIST + '\nYour cart is empty. What would you like to eat?')
    const again = await w.say('Hi there')
    expect(again.text).toBe('Hi again! Your cart is empty. What would you like to eat?')
    // Both replies are code templates: the planner is never asked. The chip writer still runs once per reply.
    expect(w.calls.planner).toBe(0)
    expect(w.calls.chips).toBe(2)
  })

  test('with quota nearly gone the chip writer is off, so a greeting uses no model call at all', async () => {
    const w = world({chips:'off'})
    await w.say('')
    await w.say('hello')
    await w.say('hi')
    expect(w.calls).toEqual({planner:0, chips:0})
  })

  test('the cart line is the real cart (count and total from the server), not example values', async () => {
    const w = world()
    await w.say('')
    await w.say('paneer butter masala')
    const added = await w.say('add the first one')
    await w.say('make it two')
    const cart = (await w.say('show my cart')).cart!
    const count = cart.items.reduce((s, i) => s + i.quantity, 0)
    expect(added.cart!.items.length).toBe(1)
    expect(count).toBe(2)
    const total = '₹' + cart.total.toLocaleString('en-IN')
    const hello = await w.say('hello')
    expect(hello.text).toBe('Hi! ' + LIST + '\nYour cart: 2 items, ' + total + '. What would you like to do next?')
    expect((await w.say('hey')).text).toBe('Hi again! Your cart: 2 items, ' + total + '. What would you like to do next?')
  })

  test('help always shows the points; after help, a greeting is short; a new chat shows them again', async () => {
    const w = world()
    await w.say('')
    expect((await w.say('what can you do?')).text).toBe(LIST + '\nYour cart is empty. What would you like to eat?')
    expect((await w.say('hello')).text).toMatch(/^Hi again! /)
    expect((await w.say('help')).text).toMatch(/^I can help you:\n• Find food/)
    await w.say('start new chat')
    expect((await w.say('hello')).text).toMatch(/^Hi! I can help you:\n/)
  })

  test('without checkout tools the points leave out checking out and tracking', async () => {
    const w = world({checkout:false})
    await w.say('')
    const hello = await w.say('hello')
    expect(hello.text).toMatch(/^Hi! I can help you:\n• Find food by dish, cuisine or budget\n• Change your cart: add, remove or change quantities\nYour cart/)
    expect(hello.text).not.toMatch(/Check out|Track/)
  })

  test('an AI planner’s greeting without its own text gets the same reply, and a repeat is short', async () => {
    const w = world({script:input => /how are you/.test(input.message) ? {tool:'reply', intent:'greeting'} : undefined})
    await w.say('')
    expect((await w.say('hey genie, how are you')).text).toBe('Hi! ' + LIST + '\nYour cart is empty. What would you like to eat?')
    expect((await w.say('hello genie, how are you doing')).text).toBe('Hi again! Your cart is empty. What would you like to eat?')
    expect(w.calls.planner).toBe(2)
  })

  test('the third miss points back to the list without repeating it', async () => {
    const w = world()
    await w.say('')
    const texts = []
    for (let i = 0; i < 3; i++) texts.push((await w.say('asdf qwer zxcv uiop')).text)
    expect(texts[1]).toBe('I’m still not sure what you need. ' + LIST)
    expect(texts[2]).toMatch(/^I still couldn’t follow that\. Try one of the options above/)
    expect((await w.say('hello')).text).toMatch(/^Hi again! /)
  })
})

describe('R64 · how the page and voice use the points', () => {
  test('helpList: one line per point after “• ”', () => {
    expect(helpList()).toBe(LIST)
    expect(helpList(false).split('\n')).toHaveLength(3)
  })

  test('replyBlocks: paragraphs and one list; a reply with no line breaks is one paragraph', () => {
    expect(replyBlocks('Hi! ' + LIST + '\nYour cart is empty. What would you like to eat?')).toEqual([
      {kind:'p', text:'Hi! I can help you:'},
      {kind:'ul', items:['Find food by dish, cuisine or budget', 'Change your cart: add, remove or change quantities',
        'Check out after you review and confirm the order', 'Track your order or view your last one']},
      {kind:'p', text:'Your cart is empty. What would you like to eat?'},
    ])
    expect(replyBlocks('Added 1 × Dal Makhani.')).toEqual([{kind:'p', text:'Added 1 × Dal Makhani.'}])
  })

  test('spoken: each point is read as its own sentence, with no bullet sounds', () => {
    expect(spoken('Hi! ' + LIST + '\nYour cart: 2 items, ₹552. What would you like to do next?')).toBe(
      'Hi! I can help you: Find food by dish, cuisine or budget. Change your cart: add, remove or change quantities. ' +
      'Check out after you review and confirm the order. Track your order or view your last one. ' +
      'Your cart: 2 items, 552 rupees. What would you like to do next?')
  })
})
