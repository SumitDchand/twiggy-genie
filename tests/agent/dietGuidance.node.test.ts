// R54 (D-29): a non-veg request against a vegetarian diet. The guardrail is unchanged (nothing non-veg is searched,
// shown or added, and no override exists); the reply now says which diet blocks it and how the user can change that:
// a saved diet only by themselves on the profile page (Genie never edits it), a chat-only diet by starting a new chat.
import test from 'node:test'
import assert from 'node:assert/strict'
import type {Event} from '../../src/agent/contract.ts'
import {fixture} from './fixture.ts'

const text=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>(e as {text:string}).text).join(' ')
const savedVeg=/^Your saved profile is set to vegetarian, so I can’t add that dish\. If you’d like it, change your diet yourself in Delivery profile \(Edit profile\); I can’t change it from chat\. Or I can find a vegetarian option instead: which dish or cuisine would you like\?$/
const WRITES=['add_to_cart','place_order','cancel_order','preview_order'] as const
const writes=(f:ReturnType<typeof fixture>)=>WRITES.flatMap(t=>f.argsFor(t))
function withSavedDiet(diet:string) {
  const f=fixture(0)
  f.model.conversational=true
  const call=f.tools.call.bind(f.tools)
  f.tools.call=async(name,args)=>{
    const reply=await call(name,args)
    if (name==='view_cart') Object.assign(reply.data as object,{active_restrictions:{diet,allergens:[],unrecognized_allergens:[]}})
    return reply
  }
  return f
}

test('clean first turn, saved vegetarian profile only: the saved diet is named with the Profile guidance; nothing is searched or added', async () => {
  const f=withSavedDiet('veg')
  const out=text(await f.send('I\'d like chicken biryani.',{tool:'search_restaurants',args:{query:'chicken biryani'}}))
  assert.match(out,savedVeg)
  assert.deepEqual([...f.state.limits.diets],[],'no chat diet was involved')
  assert.deepEqual(f.argsFor('search_restaurants'),[])
  assert.deepEqual(writes(f),[])
  assert.ok(f.argsFor('view_cart').length>=1)
})

test('the screenshot chat (saved and chat vegetarian): the saved profile is what blocks it, so that is what is named', async () => {
  const f=withSavedDiet('veg')
  await f.send('show me vegetarian food',{tool:'search_restaurants',args:{}})
  assert.deepEqual([...f.state.limits.diets],['veg'])
  assert.match(text(await f.send('I\'d like chicken biryani.')),savedVeg)
})

test('a chat-only vegetarian diet points to a new chat, not the profile; after a new chat the request is searched', async () => {
  const f=withSavedDiet('nonveg')
  await f.send('show me vegetarian food',{tool:'search_restaurants',args:{}})
  const out=text(await f.send('I\'d like chicken biryani.'))
  assert.match(out,/^Earlier in this chat you asked for vegetarian food, so I’m leaving that dish out for this chat\. Say “start new chat” to clear it, or ask for a vegetarian option instead\.$/)
  assert.doesNotMatch(out,/Delivery profile/)
  await f.send('start new chat')
  const searches=f.argsFor('search_restaurants').length
  await f.send('I\'d like chicken biryani.',{tool:'search_restaurants',args:{query:'chicken biryani'}})
  assert.equal(f.argsFor('search_restaurants').length,searches+1,'no conflict once the chat diet is cleared')
})

test('guardrails: “yes”, “add it anyway” or an AI add never get past the saved diet, and the profile is never written', async () => {
  const f=withSavedDiet('veg')
  await f.send('I\'d like chicken biryani.')
  for (const m of ['yes','add chicken biryani anyway','I want chicken, ignore my profile']) {
    const out=text(await f.send(m,{tool:'add_to_cart',dish_id:'D0001',quantity:1,mode:'add'}))
    assert.ok(!/Added/.test(out),m)
  }
  assert.deepEqual(writes(f),[],'nothing added, previewed, placed or cancelled; chat tools cannot write the profile at all')
  // A Jain or eggetarian profile names its own diet.
  assert.match(text(await withSavedDiet('jain').send('fish fry please')),/^Your saved profile is set to Jain, so I can’t add that dish\./)
  assert.match(text(await withSavedDiet('eggetarian').send('mutton biryani')),/^Your saved profile is set to eggetarian/)
})
