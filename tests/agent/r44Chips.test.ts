// R44 (D-16): the AI writes the next-step chips and predicts the next message; code decides when it may, checks
// every chip, and picks them itself when quota is nearly gone. Vitest; real controller, chat handler, MCP registry
// and domain over the v1 catalogue. A scripted chip writer stands in for the model (no network, no key).
import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'
import {createChat} from '../../src/agent/chat.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import type {Event, GenieModel, Tools} from '../../src/agent/contract.ts'
import {GENERAL_CHIPS, type GenieSuggester, type SuggestInput, type SuggestTier} from '../../src/agent/suggest.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const origin = 'http://genie.test'

type Writer = {level:SuggestTier, reply:string[] | Error}
function world(o:{city?:string, budget?:number, writer?:Writer} = {}) {
  const base = read('src/domain/examples/slice1.json').fixture_users.u_example
  const user = {...base, userId:'r44-veg', diet:'veg', allergens:[], unrecognizedAllergens:[], budget:o.budget ?? 2000, ...(o.city ? {city:o.city} : {})} as UserContext
  const repo = makeMemoryRepo({users:[user], restaurants:read('twiggy_genie_v1/restaurants.json'), dishes:read('twiggy_genie_v1/dishes.json')})
  let seq = 0
  const registry = createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo, {now:() => new Date()}, () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'))})
  const seen:SuggestInput[] = []
  const planner = createLocalPlanner()
  const model:GenieModel = {decide:(input, signal) => planner.decide(input, signal)}
  if (o.writer) {
    const w = o.writer
    model.suggester = {tier:() => w.level, async suggest(input) { seen.push(structuredClone(input)); if (w.reply instanceof Error) throw w.reply; return w.reply }} satisfies GenieSuggester
  }
  const tools:Tools & {close():Promise<void>} = {checkout:true, async close() {},
    async call(name, args) { const r = await registry.call(user, name as never, args ?? {}); return {isError:r!.isError, data:r!.structuredContent} }}
  const chat = createChat({origin, model, session:async () => ({key:'r44', profileVersion:user.profileVersion, expires:Date.now() + 3600e3, city:user.city, userId:user.userId, open:async () => tools})})
  let cursor = ''
  async function say(message:string) {
    const r = await chat(new Request(origin + '/api/chat', {method:'POST', headers:{origin, 'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({message, cursor})}))
    expect(r.status).toBe(200)
    const events = (await r.text()).split('\n').filter(Boolean).map(l => JSON.parse(l) as Event)
    const done = events.find(e => e.type === 'done')
    if (done?.type === 'done') cursor = done.cursor
    return {text:events.flatMap(e => e.type === 'text' ? [e.text] : []).join(' '), next:done?.type === 'done' ? done.next ?? [] : [],
      guess:done?.type === 'done' ? done.guess : undefined, choices:events.flatMap(e => e.type === 'choices' ? [e.choices] : []).at(-1) ?? []}
  }
  return {say, seen, user}
}

describe('R44 · the AI writes the chips and predicts the next message', () => {
  test('after a search the AI’s chips are shown, its first is the prediction, and an unsafe one is dropped', async () => {
    const w = world({writer:{level:'full', reply:['Add the first one', 'Yes please', 'Kuch meetha bhi']}})
    await w.say('')
    const r = await w.say('veg dosa')
    expect(r.choices.length).toBeGreaterThan(0)
    expect(r.next).toEqual(['Add the first one', 'Kuch meetha bhi'])
    expect(r.guess).toBe('Add the first one')
  })

  test('full level: it sees this chat, what was shown, the cart, the meal and tastes, but never diet, allergens, address or ids', async () => {
    const w = world({writer:{level:'full', reply:['Show more']}})
    await w.say('')
    await w.say('i like dosa')
    await w.say('veg dosa')
    const picked = await w.say('add the first one')
    expect(picked.text).toMatch(/^Added 1 × /)
    const input = w.seen.at(-1)!
    expect(input.tier).toBe('full')
    expect(input.said).toBe('add the first one')
    // "i like dosa" is kept as a taste (below), not as a planner turn in the chat history.
    expect(input.chat.map(c => c.said)).toEqual(['veg dosa'])
    expect(input.cart.items).toHaveLength(1)
    expect(input.cart.items[0]).toMatch(/^1 × /)
    expect(input.tastes?.like).toBe('dosa')
    expect(input.meal).toBeTruthy()
    const text = JSON.stringify(w.seen)
    for (const word of ['diet', 'allergen', 'address', 'Synthetic', w.user.userId]) expect(text).not.toContain(word)
    expect(text).not.toMatch(/\bD\d{4}\b|\bR\d{3}\b/)
  })

  test('lean level (low quota): only the last messages and the current cart and choices are sent', async () => {
    const w = world({writer:{level:'lean', reply:['Show more']}})
    await w.say('')
    for (const m of ['i like dosa', 'hello', 'thanks', 'veg dosa', 'show my cart', 'veg dosa']) await w.say(m)
    const input = w.seen.at(-1)!
    expect(input.tier).toBe('lean')
    expect(Object.keys(input).sort()).toEqual(['cart', 'chat', 'did', 'said', 'shown', 'tier'])
    expect(input.chat.length).toBeLessThanOrEqual(4)
    expect(input.chat.every(c => Object.keys(c).join() === 'said')).toBe(true)
  })

  test('off (quota nearly gone): no AI call; code’s chips are used', async () => {
    const w = world({writer:{level:'off', reply:['Should not be used']}})
    await w.say('')
    const r = await w.say('veg dosa')
    expect(w.seen).toHaveLength(0)
    expect(r.next[0]).toBe('Add the first one')
    expect(r.guess).toBeUndefined()
  })

  test('a failing chip writer never breaks the turn: code’s chips are shown', async () => {
    const w = world({writer:{level:'full', reply:Error('429')}})
    await w.say('')
    const r = await w.say('veg dosa')
    expect(r.choices.length).toBeGreaterThan(0)
    expect(r.next[0]).toBe('Add the first one')
    expect(r.guess).toBeUndefined()
  })

  test('code alone decides the chips while an order review waits (Yes / No) and when nothing could be shown', async () => {
    const w = world({writer:{level:'full', reply:['Place it now', 'Something sweet']}})
    await w.say('')
    await w.say('veg dosa')
    await w.say('add the first one')
    const calls = w.seen.length
    const review = await w.say('checkout')
    expect(review.next).toEqual(['Yes', 'No'])
    expect(review.guess).toBeUndefined()
    expect(w.seen.length).toBe(calls)
  })
})

describe('R44 · code chips without AI read the situation and rotate', () => {
  test('a low mood leads with something sweet; general chips change between turns', async () => {
    const w = world()
    await w.say('')
    const low = await w.say('i am in a bad mood')
    expect(low.next[0]).toBe('Something sweet')
    const seen = new Set<string>()
    for (const m of ['hello', 'thanks', 'hello', 'thanks']) (await w.say(m)).next.forEach(c => seen.add(c))
    expect(seen.size).toBeGreaterThan(2)
  })

  test.each(['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'])('every general chip finds dishes with no AI in %s', async city => {
    for (const chip of GENERAL_CHIPS) {
      const w = world({city})
      await w.say('')
      const r = await w.say(chip)
      expect(r.choices.length, chip + ' in ' + city + ': ' + r.text.slice(0, 120)).toBeGreaterThan(0)
    }
  })
})
