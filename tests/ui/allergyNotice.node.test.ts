// U1 + R25: wording for the conservative allergy pause and chat-hold notices. Carts come from the real
// memory-backed MCP registry (view_cart) and the real agent cartData/restrict, with synthetic users.
// No provider, network, token or database.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {cartData, coverAllergens, limits, restrict, type Limits} from '../../src/agent/safety.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {Allergen, CartView, UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {now} from '../agent/fixture.ts'
import {ALLERGY_PAUSE, CHAT_NOTICE, PANEL_TEXT, accountAllergyNotice, allergyPause, chatNotices, panelStatus, tagNotice, type Caps}
  from '../../app/(genie)/allergyNotice.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const source = (f:string) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8')
const unsafeWords = /\bsafe\b|allergen[- ]free|free (?:of|from)|guarantee|verified|complete list|no allergens/i
const full:Caps = {chat:true, checkout:true}, chatOnly:Caps = {chat:true, checkout:false}, off:Caps = {chat:false, checkout:false}

/** Real view_cart for a synthetic user, then the agent's cartData with chat limits built by the real parser. */
async function cart(saved:Allergen[], said:string[] = [], unrecognized:string[] = []) {
  const base:UserContext = read('src/domain/examples/slice1.json').fixture_users.u_example
  const user = {...base, userId:'u1-user', diet:'veg', allergens:saved, unrecognizedAllergens:unrecognized, budget:2000} as UserContext
  const repo = makeMemoryRepo({users:[user], restaurants:read('twiggy_genie_v1/restaurants.json'), dishes:read('twiggy_genie_v1/dishes.json')})
  const registry = createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo, {now:() => new Date(now)}, () => '00000000-0000-4000-8000-000000000001')})
  const r = await registry.call(user, 'view_cart', {})
  assert.equal(r!.isError, false)
  // '@pending:x' seeds a clarification stored before R31c (plain dish requests now search directly).
  const l:Limits = limits(); for (const m of said) if (m.startsWith('@pending:')) Object.assign(l, {hold:true, foodQuery:m.slice(9)}); else restrict(l, m)
  // R46: as Genie does at the start of every turn (src/agent/genie.ts current()).
  coverAllergens(l, {unknown:unrecognized.length > 0})
  return cartData(r!.structuredContent as unknown as CartView, l)
}
const all = (c:Awaited<ReturnType<typeof cart>>, caps:Caps) => [...(allergyPause(c, caps) ?? []), ...chatNotices(c, caps).lines]

test('R46: a saved, recognised allergy is not a pause; the page restates the tag rule instead', async () => {
  const saved = await cart(['peanut'])
  assert.equal(saved.blocked, false)
  for (const caps of [full, chatOnly, off]) assert.equal(allergyPause(saved, caps), null)
  assert.match(tagNotice(saved) ?? '', /^Showing only dishes whose menu tags don’t list peanut\. Tags can be incomplete and don’t cover kitchen cross-contact\.$/)
  assert.match(tagNotice(await cart([], ['avoid soy'])) ?? '', /don’t list soy/)
  assert.equal(tagNotice(await cart([])), null)
  assert.equal(tagNotice(await cart(['peanut'], [], ['durian'])), null, 'an unrecognised label pauses instead')
})

test('an allergy pause (unrecognised saved label plus a chat allergy) explains itself; actions follow capabilities', async () => {
  const c = await cart([], ['avoid peanuts'], ['durian'])
  assert.equal(c.blocked, true, 'server-derived block precedes the notice')
  assert.deepEqual(allergyPause(c, full), [ALLERGY_PAUSE.reason, CHAT_NOTICE.removeOrTrack])
  assert.deepEqual(allergyPause(c, chatOnly), [ALLERGY_PAUSE.reason, CHAT_NOTICE.remove], 'no tracking promise without checkout')
  assert.deepEqual(allergyPause(c, off), [ALLERGY_PAUSE.reason, CHAT_NOTICE.readOnly], 'no chat promise without a model')
  for (const caps of [full, chatOnly, off]) for (const line of allergyPause(c, caps)!) assert.doesNotMatch(line, unsafeWords)
  for (const caps of [chatOnly, off]) assert.doesNotMatch(allergyPause(c, caps)!.join(' '), /track|cancel/i)
  assert.doesNotMatch(allergyPause(c, off)!.join(' '), /ask Genie/i)
  assert.match(ALLERGY_PAUSE.reason, /may be incomplete/)
  assert.match(ALLERGY_PAUSE.reason, /cross-contact/)
})

test('any chat restriction shows the conversation-only scope, including a chat allergy that duplicates a saved one', async () => {
  for (const said of [['avoid peanuts'], ['jain'], ['within 30 minutes']]) {
    for (const saved of [[], ['peanut']] as Allergen[][]) {
      // R46: restating a saved allergy in chat adds nothing chat-only, so it needs no scope line.
      if (saved.length && said[0] === 'avoid peanuts') continue
      assert.ok(chatNotices(await cart(saved, said), full).lines.includes(CHAT_NOTICE.scope), JSON.stringify([saved, said]))
    }
  }
  assert.deepEqual(chatNotices(await cart(['peanut']), full), {clarify:null, lines:[]}, 'no chat restriction, no chat block')
  // R57: a price is a search limit, not a chat restriction, so it adds no “In this chat” block.
  assert.deepEqual(chatNotices(await cart([], ['under 300']), full), {clarify:null, lines:[]})
})

test('mixed chat allergy plus unknown hold is not hidden; the hold line never claims it is the only restriction', async () => {
  const c = await cart([], ['avoid peanuts and mushrooms'])
  assert.equal(c.restrictions.chat.unverified, true)
  assert.ok(c.restrictions.chat.allergens.length > 0)
  const {lines} = chatNotices(c, full)
  assert.ok(lines.includes(CHAT_NOTICE.mixed), 'the unknown part stays visible')
  assert.ok(lines.includes(CHAT_NOTICE.scope))
  assert.match(CHAT_NOTICE.mixed, /may not be checkable.*other restrictions may also apply/)
  const unknown = chatNotices(await cart([], ['no mushrooms']), chatOnly).lines
  assert.deepEqual(unknown, [CHAT_NOTICE.unverified, CHAT_NOTICE.remove, CHAT_NOTICE.scope])
  assert.deepEqual(chatNotices(await cart([], ['no mushrooms']), off).lines, [CHAT_NOTICE.unverified, CHAT_NOTICE.readOnly, CHAT_NOTICE.scope])
  for (const t of all(c, full)) assert.doesNotMatch(t, unsafeWords)
  assert.equal(all(c, full).filter(t => t === CHAT_NOTICE.removeOrTrack).length, 1, 'actions stated once, in the allergy note')
})

test('a pending food clarification invites a search only when nothing would refuse it', async () => {
  const plain = await cart([], ['@pending:momos'])
  assert.equal(plain.restrictions.chat.clarifyFood, 'momos', 'fixture: a stored food clarification')
  assert.equal(chatNotices(plain, full).clarify, 'momos')
  assert.equal(chatNotices(plain, off).clarify, null, 'no chat, no invitation')
  // R46: a recognised allergy (saved or said) no longer refuses the search, so the invitation stays.
  for (const c of [await cart(['peanut'], ['@pending:momos']), await cart([], ['avoid peanuts', '@pending:momos'])]) {
    const n = chatNotices(c, full)
    assert.equal(n.clarify, 'momos')
    assert.equal(allergyPause(c, full), null)
  }
  const paused = chatNotices(await cart([], ['avoid peanuts', '@pending:momos'], ['durian']), full)
  assert.equal(paused.clarify, null, 'no "reply food only to search" during the allergy pause')
  assert.equal(chatNotices(await cart([], ['@pending:momos'], ['durian']), full).clarify, null, 'unknown saved restriction')
})

test('no allergy note without a recognised allergy, or when the cart is not blocked', async () => {
  assert.equal(allergyPause(await cart([]), full), null)
  assert.equal(allergyPause(await cart([], [], ['durian']), full), null, 'unrecognised labels keep their existing warning')
  assert.equal(allergyPause(null, full), null)
  const c = await cart(['peanut'])
  assert.equal(allergyPause({...c, blocked:false}, full), null, 'the UI never infers a pause the server did not report')
})

test('account notice: recognised saved allergy only; no capability promises or safety claims', () => {
  assert.equal(accountAllergyNotice([], []), null)
  assert.equal(accountAllergyNotice(['durian'], ['durian']), null)
  assert.equal(accountAllergyNotice(['peanut'], []), ALLERGY_PAUSE.saved)
  assert.equal(accountAllergyNotice(['peanut', 'durian'], ['durian']), ALLERGY_PAUSE.saved)
  assert.doesNotMatch(ALLERGY_PAUSE.saved, unsafeWords)
  assert.doesNotMatch(ALLERGY_PAUSE.saved, /track|cancel|remove|you can still/i, 'the account page cannot know chat or checkout capability')
  assert.match(ALLERGY_PAUSE.saved, /leaves out dishes whose menu tags list your allergens and asks once per chat.*can be incomplete.*cross-contact/)
  for (const t of [...Object.values(ALLERGY_PAUSE), ...Object.values(CHAT_NOTICE)]) {
    assert.doesNotMatch(t, unsafeWords)
    assert.doesNotMatch(t, /remove (?:the |your )?allerg/i, 'never nudges dropping an allergy')
  }
})

test('pages render the notices from these helpers; session wiring is untouched', () => {
  const genie = source('app/(genie)/genie/page.tsx'), account = source('app/(genie)/account/page.tsx')
  // R33: one status card from panelStatus (allergy, unknown, question, hold, blocked, cap, checkout), never stacked.
  assert.match(genie, /const status=panelStatus\(cart,caps\)/)
  assert.match(genie, /<div role=\{status\.tone==='info'\?'status':'note'\} aria-label=\{status\.label\}/)
  assert.match(genie, /\{status\.details\.length>0 && <details><summary>/, 'full wording stays reachable')
  assert.doesNotMatch(genie, /I couldn’t verify a restriction|You can still remove items/, 'no hard-coded capability wording left')
  assert.match(genie, /<p>\{CHAT_NOTICE\.scope\}<\/p>/, 'chat-only scope stays reachable')
  assert.match(genie, /caps=\{\{chat:!!ready\?\.model,checkout:!!ready\?\.model&&!!ready\.checkout\}\}/)
  assert.match(account, /\{accountAllergyNotice\(saved\.profile\.allergens,saved\.unsupported,saved\.profile\.allergenAck\) &&\s*<p role=\{saved\.profile\.allergenAck\?'note':'alert'\}>/)
  assert.match(genie, /accountChange=useEffectEvent\(\(kind:Notice\)=>\{\s*guard\.change\(\)\s*setBusy\(false\)/)
  assert.equal(account.split('announceAccountChange(').length - 1, 1)
  assert.match(genie, /\{ready\?\.model&&<p className=\{s\.note\}>Depending on server configuration, chat messages may be sent to an external AI model provider; don’t include personal or health details\.<\/p>\}/,
    'R29: provider disclosure shown only when a model is connected, and not folded away')
})

// R33: the cart panel shows one status card. Real carts from the MCP registry and the real parser.
test('R33 · panel status: one card, highest priority first; full wording kept in details; no safety claims', async () => {
  // R46: a saved, recognised allergy raises no card (the tag notice line covers it).
  assert.equal(panelStatus(await cart(['peanut']), full), null)
  const allergy = panelStatus(await cart([], ['avoid peanuts'], ['durian']), full)!
  assert.equal(allergy.tone, 'alert')
  assert.equal(allergy.label, 'Allergy ordering pause')
  assert.equal(allergy.summary, PANEL_TEXT.allergySummary)
  assert.match(allergy.summary, /can’t confirm every ingredient or kitchen cross-contact/, 'the reason stays visible, not folded')
  assert.deepEqual(allergy.details, [ALLERGY_PAUSE.reason, CHAT_NOTICE.removeOrTrack, CHAT_NOTICE.mixed])
  assert.equal(allergy.profileLink, true)
  // A chat allergy plus an unknown requirement: the hold card shows, and the "mixed" line is not hidden.
  const mixed = panelStatus(await cart([], ['avoid peanuts and mushrooms']), full)!
  assert.equal(mixed.tone, 'caution')
  assert.ok(mixed.details.includes(CHAT_NOTICE.mixed))
  const unknown = panelStatus(await cart([], [], ['durian']), full)!
  assert.deepEqual([unknown.tone, unknown.title, unknown.profileLink], ['alert', PANEL_TEXT.unknownTitle, true])
  const hold = panelStatus(await cart([], ['i am diabetic']), full)!
  assert.deepEqual([hold.tone, hold.title], ['caution', PANEL_TEXT.holdTitle])
  assert.deepEqual(hold.details, [CHAT_NOTICE.unverified, CHAT_NOTICE.removeOrTrack])
  // R34: an unfamiliar self-description (including a fasting observance, as in R33) gets a question, not a hold.
  const question = panelStatus(await cart([], ['my grandmother is buddhist']), full)!
  assert.deepEqual([question.tone, question.title, question.summary], ['info', PANEL_TEXT.questionTitle, PANEL_TEXT.unclearSummary])
  // R34: the question is not a restriction, but checkout still waits for the answer, so without chat a checkout pause shows.
  assert.equal(panelStatus(await cart([], ['my grandmother is buddhist']), off)?.tone, 'caution', 'no question card without chat')
  const fasting = panelStatus(await cart([], ['my grandmother observes ekadashi']), full)!
  assert.deepEqual([fasting.tone, fasting.title], ['info', PANEL_TEXT.questionTitle])
  const food = panelStatus(await cart([], ['@pending:momos']), full)!
  assert.match(food.summary, /^For “momos”, reply “food only”/)
  assert.equal(panelStatus(await cart([]), full), null, 'nothing to flag, no card')
  assert.equal(panelStatus(await cart([], ['what vegetarian dishes do you have under 300']), full), null, 'an ordinary question raises no card')
  for (const s of [allergy, mixed, unknown, hold, question, food])
    for (const text of [s.title, s.summary, ...s.details]) assert.doesNotMatch(text, unsafeWords)
  for (const text of Object.values(PANEL_TEXT)) assert.doesNotMatch(text, /remove (?:the |your )?allerg/i)
})

test('R33 · panel status: blocked items are named, and a chat cap overrun says how much to reduce', async () => {
  const base = await cart([])
  const line = {dish_id:'D0005', name:'Paneer Tikka', quantity:2, unit_price:150, line_total:300}
  const withItem = {...base, items:[line], total:300}
  const blocked = panelStatus({...withItem, blocked:true, restrictions:{...base.restrictions, blockedItems:['D0005']}}, full)!
  assert.deepEqual([blocked.tone, blocked.summary], ['caution', 'Paneer Tikka — remove it to check out.'])
  // R57: there is no chat spending limit, so an unblocked cart over an earlier search price gets no status line.
  assert.equal(panelStatus(withItem, full), null)
})
