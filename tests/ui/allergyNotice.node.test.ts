// U1 + R25: wording for the conservative allergy pause and chat-hold notices. Carts come from the real
// memory-backed MCP registry (view_cart) and the real agent cartData/restrict, with synthetic users.
// No provider, network, token or database.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {cartData, limits, restrict, type Limits} from '../../src/agent/safety.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {Allergen, CartView, UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {now} from '../agent/fixture.ts'
import {ALLERGY_PAUSE, CHAT_NOTICE, accountAllergyNotice, allergyPause, chatNotices, type Caps}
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
  return cartData(r!.structuredContent as unknown as CartView, l)
}
const all = (c:Awaited<ReturnType<typeof cart>>, caps:Caps) => [...(allergyPause(c, caps) ?? []), ...chatNotices(c, caps).lines]

test('a saved allergy explains the pause the server already applies; actions follow capabilities', async () => {
  const c = await cart(['peanut'])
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
  for (const said of [['avoid peanuts'], ['under 300'], ['jain'], ['within 30 minutes']]) {
    for (const saved of [[], ['peanut']] as Allergen[][])
      assert.ok(chatNotices(await cart(saved, said), full).lines.includes(CHAT_NOTICE.scope), JSON.stringify([saved, said]))
  }
  assert.deepEqual(chatNotices(await cart(['peanut']), full), {clarify:null, lines:[]}, 'no chat restriction, no chat block')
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
  for (const c of [await cart(['peanut'], ['@pending:momos']), await cart([], ['avoid peanuts', '@pending:momos'])]) {
    const n = chatNotices(c, full)
    assert.equal(n.clarify, null, 'no "reply food only to search" during the allergy pause')
    assert.ok(n.lines.includes(CHAT_NOTICE.scope))
    assert.ok(allergyPause(c, full))
  }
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
  assert.match(ALLERGY_PAUSE.saved, /may be incomplete.*cross-contact/)
  for (const t of [...Object.values(ALLERGY_PAUSE), ...Object.values(CHAT_NOTICE)]) {
    assert.doesNotMatch(t, unsafeWords)
    assert.doesNotMatch(t, /remove (?:the |your )?allerg/i, 'never nudges dropping an allergy')
  }
})

test('pages render the notices from these helpers; session wiring is untouched', () => {
  const genie = source('app/(genie)/genie/page.tsx'), account = source('app/(genie)/account/page.tsx')
  assert.match(genie, /const allergy=allergyPause\(cart,caps\)/)
  assert.match(genie, /const notices=chatNotices\(cart,caps\)/)
  assert.match(genie, /const paused=!!allergy\|\|/, 'generic "Checkout paused" is replaced, not stacked')
  assert.match(genie, /\{allergy && <div role="note" aria-label="Allergy ordering pause"/)
  assert.match(genie, /\{notices\.clarify && <p/)
  assert.match(genie, /\{notices\.lines\.map\(/)
  assert.doesNotMatch(genie, /I couldn’t verify a restriction|You can still remove items/, 'no hard-coded capability wording left')
  assert.match(genie, /caps=\{\{chat:!!ready\?\.model,checkout:!!ready\?\.model&&!!ready\.checkout\}\}/)
  assert.match(account, /\{accountAllergyNotice\(saved\.profile\.allergens,saved\.unsupported,saved\.profile\.allergenAck\) &&\s*<p role=\{saved\.profile\.allergenAck\?'note':'alert'\}>/)
  assert.match(genie, /accountChange=useEffectEvent\(\(kind:Notice\)=>\{\s*guard\.change\(\)\s*setBusy\(false\)/)
  assert.equal(account.split('announceAccountChange(').length - 1, 1)
  assert.match(genie, /\{ready\?\.model&&'Depending on server configuration, chat messages may be sent to an external AI model provider; don’t include personal or health details\./,
    'R29: provider disclosure shown only when a model is connected')
})
