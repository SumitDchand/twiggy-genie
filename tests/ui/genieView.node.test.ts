// R15 A-R1 and R17 CX-29: Genie page view transitions and the bounded request helper. The real chat handler,
// controller, MCP registry and memory store, with a scripted model, two synthetic accounts and synthetic faults
// (lost reads, gateway responses, stalled streams, account switches). No provider, network, token or database.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {createChat, type Session} from '../../src/agent/chat.ts'
import {presentation, type Availability} from '../../src/agent/availability.ts'
import type {Cart, GenieModel, Summary} from '../../src/agent/contract.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {add, menu, now, preview} from '../agent/fixture.ts'
import {accountChanged, begin, checkLines, checksFor, empty, receive, request, sessionGuard, settle, WARNINGS, type Checks, type Shown}
  from '../../app/(genie)/genie/view.ts'

const read = (f:string) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'))
const texts = (s:Shown) => s.rows.flatMap(r => r.type === 'text' || r.type === 'user' ? [r.text] : [])
const ready = (r:Availability|null) => r?.kind === 'ready'
const previewRow = (s:Shown) => s.rows.find(r => r.type === 'preview') as (Extract<Shown['rows'][number], {type:'preview'}>|undefined)
const unsafeWords = /\bsafe\b|allergen[- ]free|free (?:of|from)|guarantee/i

type Opts = {
  truncateAfter?:RegExp, cursor?:string, networkError?:boolean, gateway?:number, gatewayBeforeServer?:boolean,
  stallAfter?:RegExp, hang?:boolean, deadlineMs?:number,
}

function world(extra:Partial<UserContext> = {}) {
  const origin = 'http://127.0.0.1:3000'
  const base:UserContext = read('src/domain/examples/slice1.json').fixture_users.u_example
  const users = {
    a:{...base, userId:'ui-user', diet:'veg', allergens:[], budget:2000, ...extra} as UserContext,
    b:{...base, userId:'ui-user-b', diet:'veg', allergens:[], budget:2000} as UserContext,
  }
  const repo = makeMemoryRepo({users:[users.a, users.b], restaurants:read('twiggy_genie_v1/restaurants.json'), dishes:read('twiggy_genie_v1/dishes.json')})
  let seq = 0
  const registry = createMcpToolHandler({commerce:createCommerceService(repo),
    checkout:createCheckoutService(repo, {now:() => new Date(now)}, () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'))})
  const model:GenieModel = {async decide({message}) {
    if (message === 'show menu') return menu
    if (message.startsWith('add ')) return {...add, dish_id:message.slice(4)}
    if (message === 'checkout') return preview
    return {tool:'view_cart'}
  }}
  const faults = {failReadsAfterPlace:false, armed:false, signedOut:false, who:'a' as 'a'|'b',
    pause:undefined as undefined|{arrived:()=>void, release:Promise<void>}}
  const handler = createChat({origin, model, now:() => now, session:async () => {
    if (faults.signedOut) return null
    const who = faults.who, user = users[who]
    return {key:'k-' + who, profileVersion:user.profileVersion, expires:now + 600000,
      async open() { return {checkout:true, async close() {}, async call(name, args) {
        if (faults.pause && name === 'view_cart') { const p = faults.pause; faults.pause = undefined; p.arrived(); await p.release }
        if (faults.armed && name === 'view_cart') throw new Error('synthetic read failure')
        const r = await registry.call(user, name, args)
        if (name === 'place_order' && !r!.isError && faults.failReadsAfterPlace) faults.armed = true
        return {isError:r!.isError, data:r!.structuredContent}
      }}}} as Session
  }})
  const cursors = {a:'', b:''}
  let shown:Shown = empty
  const guard = sessionGuard()
  const call = (body:BodyInit) => handler(new Request(origin + '/api/chat', {method:'POST',
    headers:{origin, 'content-type':'application/x-www-form-urlencoded'}, body}))
  // Mirrors page.tsx send(): begin → request (receive each streamed event) → settle unless dropped.
  async function send(message:string, o:Opts = {}) {
    const turn = guard.begin()
    assert.ok(turn, 'one request at a time')
    shown = begin(shown, message)
    const who = faults.who
    const fetcher:typeof fetch = async (_url, init) => {
      if (o.networkError) throw new TypeError('synthetic network failure')
      if (o.hang) return new Promise<Response>(() => {})
      if (o.gateway && o.gatewayBeforeServer) return new Response('Bad gateway', {status:o.gateway})
      let res = await call(init!.body!)
      if (o.gateway) { await res.text(); return new Response('Gateway timeout', {status:o.gateway}) }
      const cut = o.truncateAfter ?? o.stallAfter
      if (cut && res.status === 200) {
        const lines = (await res.text()).split('\n').filter(Boolean)
        const at = lines.findIndex(l => cut.test(l))
        assert.ok(at >= 0, 'cut point present')
        const head = lines.slice(0, at + 1).join('\n') + '\n'
        res = o.stallAfter // the stream stays open forever after the head
          ? new Response(new ReadableStream({start(c) { c.enqueue(new TextEncoder().encode(head)) }}), {status:200, headers:res.headers})
          : new Response(head, {status:200, headers:res.headers})
      }
      return res
    }
    const result = await request({fetch:fetcher, message, cursor:o.cursor ?? cursors[who], signal:turn.signal,
      deadlineMs:o.deadlineMs ?? 5000, current:turn.current, receive:e => { shown = receive(shown, e) }})
    turn.end()
    if (!result) return null
    shown = settle(shown, message, result)
    if (result.kind === 'ready') cursors[who] = result.ready.cursor
    return result
  }
  /** What the page does on a SESSION_CHANNEL message, and on unmount. */
  function switchAccount(to:'a'|'b') { faults.who = to; guard.change(); shown = accountChanged() }
  const unmount = () => guard.change()
  async function previewed(dish = 'D0005') {
    assert.ok(ready(await send('')))
    await send('show menu'); await send('add ' + dish)
    assert.ok(ready(await send('checkout')))
    assert.ok(previewRow(shown))
  }
  return {send, previewed, switchAccount, unmount, repo, faults, get shown() { return shown }}
}

test('A-R1 repro: placement succeeds, the cart re-read fails; the order text stays with a warning and chat is disabled', async () => {
  const w = world()
  await w.previewed()
  w.faults.failReadsAfterPlace = true
  const r = await w.send('yes')
  assert.equal(w.repo.counts().orders, 1)
  assert.equal(r?.kind, 'cart')
  assert.equal(r?.ready, null, 'composer stays disabled: page requires ready.model')
  assert.ok(texts(w.shown).some(t => /^Order \S+ placed for ₹286\.$/.test(t)), 'authoritative outcome remains visible')
  assert.equal(texts(w.shown)[0], 'yes', 'only this turn is kept')
  assert.equal(previewRow(w.shown), undefined, 'the earlier preview (address, items) is dropped')
  assert.equal(w.shown.cart, null, 'unverified cart is not shown')
  assert.equal(w.shown.warning, 'uncertain')
  assert.doesNotMatch(WARNINGS.uncertain, /try again|retry now/i)
  assert.equal(presentation(r!).title, 'Cart service unavailable')
})

test('A-R1: after the warning, a resync re-enables chat; a repeated “yes” cannot place a duplicate', async () => {
  const w = world()
  await w.previewed()
  w.faults.failReadsAfterPlace = true
  await w.send('yes')
  w.faults.armed = false
  const sync = await w.send('')
  assert.ok(ready(sync))
  assert.deepEqual([w.shown.rows.filter(r => r.type !== 'trace').length, w.shown.warning], [0, 'reloaded'])
  assert.deepEqual(w.shown.cart?.items, [], 'the server cart was cleared by the placement')
  const again = await w.send('yes')
  assert.ok(ready(again))
  assert.ok(texts(w.shown).includes('That approval is no longer valid. Ask for a fresh preview.'))
  assert.equal(w.repo.counts().orders, 1, 'no duplicate placement')
  assert.equal(w.shown.warning, null, 'a successful message turn clears the warning')
})

test('A-R1: a stream cut after the placement text is “interrupted” and keeps the outcome with a warning', async () => {
  const w = world()
  await w.previewed()
  const r = await w.send('yes', {truncateAfter:/placed for/})
  assert.equal(r?.kind, 'interrupted')
  assert.equal(w.repo.counts().orders, 1)
  assert.ok(texts(w.shown).some(t => t.includes('placed for')))
  assert.deepEqual([w.shown.cart, w.shown.warning], [null, 'uncertain'])
})

test('CX-29: a gateway 504 after the server placed the order warns; 5xx/4xx before the server warn too; no duplicate', async () => {
  const w = world()
  await w.previewed()
  const r = await w.send('yes', {gateway:504})
  assert.equal(r?.kind, 'service')
  assert.equal(w.repo.counts().orders, 1, 'the write reached the server')
  assert.deepEqual([texts(w.shown), w.shown.cart, w.shown.warning], [['yes'], null, 'uncertain'])
  assert.ok(ready(await w.send('')))
  assert.equal(w.shown.warning, 'reloaded')
  await w.send('yes')
  assert.equal(w.repo.counts().orders, 1, 'a repeated yes after the gateway error cannot place again')
  for (const status of [502, 503, 504, 400, 408]) {
    const v = world()
    assert.ok(ready(await v.send('')))
    const failed = await v.send('show menu', {gateway:status, gatewayBeforeServer:true})
    assert.equal(failed?.ready, null, 'chat disabled until refresh')
    assert.deepEqual([texts(v.shown), v.shown.cart, v.shown.warning], [['show menu'], null, 'uncertain'], String(status))
  }
})

test('CX-29: a stream that never ends, or a fetch that never answers, settles within the client deadline', async () => {
  const w = world()
  await w.previewed()
  let start = Date.now()
  const r = await w.send('yes', {stallAfter:/placed for/, deadlineMs:40})
  assert.ok(Date.now() - start < 2000, 'bounded')
  assert.equal(r?.kind, 'interrupted')
  assert.equal(w.repo.counts().orders, 1)
  assert.ok(texts(w.shown).some(t => /placed for ₹286/.test(t)), 'the streamed outcome is kept')
  assert.deepEqual([w.shown.cart, w.shown.warning], [null, 'uncertain'])
  start = Date.now()
  const hung = await w.send('', {hang:true, deadlineMs:40})
  assert.ok(Date.now() - start < 2000)
  assert.deepEqual([hung?.kind, w.shown.rows, w.shown.warning], ['interrupted', [], 'uncertain'], 'a hung sync keeps the warning, shows nothing')
  assert.ok(ready(await w.send('')), 'refresh works after the deadline')
  await w.send('yes')
  assert.equal(w.repo.counts().orders, 1, 'no duplicate after a deadline')
  const pending = w.send('show menu', {hang:true, deadlineMs:5000})
  w.unmount()
  assert.equal(await pending, null, 'a page unmount aborts and drops the result')
})

test('CX-29: an account switch during an outstanding turn drops the late result and shows no previous-account rows', async () => {
  const w = world()
  await w.previewed()
  let arrived!:()=>void
  let release!:()=>void
  const waiting = new Promise<void>(r => { arrived = r })
  w.faults.pause = {arrived:() => arrived(), release:new Promise<void>(r => { release = r })}
  const late = w.send('show menu')
  await waiting
  w.switchAccount('b')
  release()
  assert.equal(await late, null, 'the earlier session’s result is not displayed')
  assert.deepEqual(w.shown, empty)
  assert.ok(ready(await w.send('')))
  assert.deepEqual([w.shown.rows.filter(r => r.type !== 'trace'), w.shown.cart?.items], [[], []], 'B sees only B’s empty cart')
  await w.send('show menu')
  assert.ok(!texts(w.shown).some(t => /placed/.test(t)))
  assert.equal(previewRow(w.shown), undefined, 'no preview from A')
  // Documented limit: without the account-change notice, a stale cursor is the only signal. It clears everything.
  const v = world()
  await v.previewed()
  v.faults.who = 'b'
  const stale = await v.send('show menu')
  assert.equal(stale?.kind, 'stale')
  assert.deepEqual(v.shown, empty)
})

test('a network failure on a message keeps only that message and warns; on a sync it clears', async () => {
  const w = world()
  await w.previewed()
  const r = await w.send('yes', {networkError:true})
  assert.equal(r?.ready, null)
  assert.deepEqual([texts(w.shown), w.shown.cart, w.shown.warning], [['yes'], null, 'uncertain'])
  assert.equal(w.repo.counts().orders, 0)
  await w.send('', {networkError:true})
  assert.deepEqual([w.shown.rows, w.shown.cart, w.shown.warning], [[], null, 'uncertain'])
})

test('stale and signed-out results clear prior rows, cart and warning', async () => {
  const w = world()
  await w.previewed()
  await w.send('yes', {networkError:true})
  const stale = await w.send('show menu', {cursor:'wrong-cursor'})
  assert.equal(stale?.kind, 'stale')
  assert.deepEqual(w.shown, empty)
  const v = world()
  await v.previewed()
  v.faults.failReadsAfterPlace = true
  await v.send('yes')
  assert.equal(v.shown.warning, 'uncertain')
  v.faults.signedOut = true
  const out = await v.send('')
  assert.equal(out?.kind, 'signedOut')
  assert.deepEqual(v.shown, empty, 'no previous-account rows, cart or warning remain')
})

test('a sync whose cart read fails shows no rows or cart but keeps an open warning', async () => {
  const w = world()
  await w.previewed()
  w.faults.failReadsAfterPlace = true
  await w.send('yes')
  const r = await w.send('')
  assert.equal(r?.kind, 'cart')
  assert.deepEqual([w.shown.rows, w.shown.cart, w.shown.warning], [[], null, 'uncertain'])
})

test('normal success: rows, the verified outcome and the cart are shown with no warning', async () => {
  const w = world()
  assert.ok(ready(await w.send('')))
  await w.send('show menu')
  const r = await w.send('add D0005')
  assert.ok(ready(r))
  assert.ok(texts(w.shown).some(t => /^Added 1 × .+ \(₹[\d,]+ each\)\. Your cart total is now ₹[\d,]+ for 1 item\./.test(t)))
  assert.deepEqual(w.shown.cart?.items.map(i => i.dish_id), ['D0005'])
  assert.equal(w.shown.warning, null)
  await w.send('checkout')
  assert.ok(ready(await w.send('yes')))
  assert.ok(texts(w.shown).some(t => /^Order \S+ placed for ₹286\.$/.test(t)))
  assert.ok(previewRow(w.shown), 'earlier rows stay on success')
  assert.deepEqual([w.shown.cart?.items, w.shown.warning, w.repo.counts().orders], [[], null, 1])
})

test('preview checks: only server-checked values, the cross-contact limit, and never a safety claim', async () => {
  const w = world()
  await w.previewed()
  const row = previewRow(w.shown)!
  assert.deepEqual(row.checks, {diet:'veg', allergens:[], cap:null, chatOnly:false})
  const lines = checkLines(row.checks).join(' ')
  assert.match(lines, /saved diet \(vegetarian\)/)
  assert.match(lines, /no saved allergens, so no allergen tags were checked/)
  assert.match(lines, /may still contain allergens/)
  assert.match(lines, /cross-contact/)
  // A saved allergy: whether the server refuses the preview (fail-closed boundary, CX-34) or allows it, the page
  // must never present allergens as cleared. Any preview shown carries the incompleteness caveat; none places.
  const p = world({allergens:['peanut']})
  assert.ok(ready(await p.send('')))
  await p.send('show menu'); await p.send('add D0005'); await p.send('checkout')
  for (const r of p.shown.rows) if (r.type === 'preview')
    assert.match(checkLines(r.checks).join(' '), /may still contain allergens[\s\S]*cross-contact/)
  assert.equal(p.repo.counts().orders, 0)
  assert.match(checkLines({diet:'veg', allergens:['peanut'], cap:null, chatOnly:false}).join(' '), /menu tag for your saved allergens: peanut/)
  // A cap stated in chat is sent as max_total, which the server enforces.
  const c = world()
  assert.ok(ready(await c.send('')))
  await c.send('show menu'); await c.send('add D0005')
  await c.send('under ₹300'); await c.send('checkout')
  const capped = previewRow(c.shown)?.checks
  assert.ok(capped, 'preview with a stated cap')
  assert.equal(capped.cap, 299)
  assert.match(checkLines(capped).join(' '), /within your ₹299 limit/)
  assert.ok(checkLines({...capped, chatOnly:true}).some(l => /applied by Genie, not by this server check/.test(l)))
  // Pure: anything that does not match this turn's server cart exactly gives no checks.
  const summary:Summary = row.summary
  const good:Cart = {version:1, items:summary.items, total:summary.total, blocked:false, budget:2000,
    restrictions:{saved:{diet:'jain', allergens:['peanut', 'tree_nut'], unknown:false,acknowledged:false}, chat:{diets:[], allergens:[], unverified:false, cap:null}, blockedItems:[]}}
  assert.ok(checksFor(good, summary))
  for (const bad of [null, {...good, total:good.total + 1}, {...good, items:[]}, {...good, blocked:true},
    {...good, restrictions:{...good.restrictions, blockedItems:['D0005']}},
    {...good, restrictions:{...good.restrictions, saved:{...good.restrictions.saved, unknown:true}}}] as (Cart|null)[])
    assert.equal(checksFor(bad, summary), null)
  const bare = receive(begin(empty, 'x'), {type:'preview', summary, again:false})
  assert.equal(previewRow(bare)?.checks, null, 'a preview without a cart from the same turn has no checks')
  assert.match(checkLines(null).join(' '), /aren’t available/)
  const variants:(Checks|null)[] = [null, {diet:'veg', allergens:[], cap:null, chatOnly:false},
    {diet:'jain', allergens:['peanut', 'tree_nut'], cap:null, chatOnly:true}, {diet:'nonveg', allergens:['dairy'], cap:500, chatOnly:false}]
  const all = variants.flatMap(checkLines)
  for (const line of [...all, ...Object.values(WARNINGS)]) assert.doesNotMatch(line, unsafeWords, line)
  assert.ok(all.some(l => /tree nut/.test(l)), 'tags are shown as words')
})

test('pure transitions: every availability kind', () => {
  const rows = [{type:'user' as const, text:'earlier'}, {type:'text' as const, text:'Earlier reply.'},
    {type:'user' as const, text:'hi'}, {type:'text' as const, text:'Order X placed.'}]
  const cart:Cart = {version:1, items:[], total:0, blocked:false, budget:500,
    restrictions:{saved:{diet:'veg', allergens:[], unknown:false,acknowledged:false}, chat:{diets:[], allergens:[], unverified:false, cap:null}, blockedItems:[]}}
  const s:Shown = {rows, cart, warning:null, from:2, turnCart:cart}
  const fail = (kind:Exclude<Availability['kind'], 'ready'>):Availability => ({kind, ready:null})
  for (const kind of ['signedOut', 'origin', 'stale'] as const) {
    assert.deepEqual(settle(s, 'x', fail(kind)), empty, kind)
    assert.deepEqual(settle({...s, warning:'uncertain'}, '', fail(kind)), empty, kind)
  }
  for (const kind of ['cart', 'interrupted', 'service', 'rejected'] as const)
    assert.deepEqual(settle(s, 'x', fail(kind)), {...empty, rows:rows.slice(2), warning:'uncertain'}, kind)
  for (const kind of ['cart', 'interrupted', 'service', 'rejected', 'checking'] as const) {
    assert.deepEqual(settle(s, '', fail(kind)), empty, kind)
    assert.equal(settle({...s, warning:'uncertain'}, '', fail(kind)).warning, 'uncertain')
  }
  const done = {type:'done' as const, cursor:'c', model:true, checkout:false, useHistory:false}
  assert.equal(settle({...s, warning:'uncertain'}, '', {kind:'ready', ready:done}).warning, 'reloaded')
  assert.equal(settle({...s, warning:'reloaded'}, 'hello', {kind:'ready', ready:done}).warning, null)
  assert.deepEqual(settle(s, 'hello', {kind:'ready', ready:done}).rows, rows, 'success keeps the transcript')
  assert.deepEqual(begin(s, ''), empty)
  const long = begin({...s, rows:Array.from({length:200}, () => rows[0])}, 'new')
  assert.deepEqual([long.rows.length, long.from, long.turnCart], [91, 90, null])
  const calling = receive(empty, {type:'trace', tool:'view_cart', status:'calling'})
  assert.deepEqual(receive(calling, {type:'trace', tool:'view_cart', status:'ok'}).rows, [{type:'trace', tool:'view_cart', status:'ok'}])
  assert.equal(receive(empty, {type:'cart', cart}).cart, cart)
  assert.deepEqual(accountChanged(), empty)
  for (const text of Object.values(WARNINGS)) assert.doesNotMatch(text, /\d|order id|₹/i, 'warnings carry no account data')
})

test('session guard: one request at a time; a change aborts and orphans the request in flight', async () => {
  const g = sessionGuard()
  const a = g.begin()!
  assert.ok(a.current() && !a.signal.aborted)
  assert.equal(g.begin(), null, 'no concurrent request')
  a.end()
  const b = g.begin()!
  g.change()
  assert.deepEqual([b.current(), b.signal.aborted], [false, true], 'account change or unmount')
  const c = g.begin()
  assert.ok(c?.current(), 'the next request starts after a change')
  b.end() // a late end from the orphaned request must not free the new one
  assert.equal(g.begin(), null)
  c!.end()
  assert.ok(g.begin())
  // The page source keeps the protections in the guard, not in render-time ref writes.
  const page = readFileSync(new URL('../../app/(genie)/genie/page.tsx', import.meta.url), 'utf8')
  assert.match(page, /const \[guard\]=useState\(sessionGuard\)/)
  assert.match(page, /guard\.change\(\)[\s\S]*setShown\(kind==='profile'\?profileChanged\(\):accountChanged\(\)\)/, 'an account change bumps the epoch before clearing')
  assert.match(page, /return \(\)=>\{clearTimeout\(start\);guard\.change\(\)\}/, 'unmount orphans the request')
  assert.match(page, /current:turn\.current/)
  assert.doesNotMatch(page, /\.current=send|eslint-disable/)
})

test('account switch via the guard: events streamed after the change are not applied', async () => {
  const g = sessionGuard()
  let shown:Shown = begin(empty, 'show menu')
  let push!:(line:string)=>void
  const body = new ReadableStream<Uint8Array>({start(c) { push = line => c.enqueue(new TextEncoder().encode(line + '\n')) }})
  const turn = g.begin()!
  const pending = request({fetch:async () => new Response(body, {status:200}), message:'show menu', cursor:'c', signal:turn.signal,
    deadlineMs:5000, current:turn.current, receive:e => { shown = receive(shown, e) }})
  await new Promise(r => setTimeout(r, 5))
  push(JSON.stringify({type:'text', text:'before'}))
  await new Promise(r => setTimeout(r, 5))
  g.change(); shown = accountChanged()
  push(JSON.stringify({type:'text', text:'after the switch'}))
  assert.equal(await pending, null)
  assert.deepEqual(shown, empty, 'nothing from the earlier session, before or after the switch')
})

test('R31d · an empty choices event draws no empty card list; a non-empty one still does', () => {
  const start = begin(empty, 'cake')
  const blank = receive(start, {type:'choices', choices:[]})
  assert.deepEqual(blank.rows, start.rows)
  const one = {id:'D0001', restaurant:'R001', name:'Rasmalai', price:120, spice:0, veg:'veg', allergens:[], eta:30} as never
  const shown = receive(blank, {type:'choices', choices:[one]})
  assert.equal(shown.rows.length, start.rows.length + 1)
  assert.equal(shown.rows.at(-1)?.type, 'choices')
})

test('R37 closing note text: plain minutes, "only" at ten or less, passed at zero', async () => {
  const {closingText} = await import('../../app/(genie)/genie/view.ts')
  const c = {restaurant:'Tiffin Darbar 63', at:'23:00'}
  assert.equal(closingText(c, 40), 'Tiffin Darbar 63 closes at 23:00 · 40 minutes left')
  assert.equal(closingText(c, 11), 'Tiffin Darbar 63 closes at 23:00 · 11 minutes left')
  assert.equal(closingText(c, 10), 'Tiffin Darbar 63 closes at 23:00 · only 10 minutes left')
  assert.equal(closingText(c, 1), 'Tiffin Darbar 63 closes at 23:00 · only 1 minute left')
  assert.equal(closingText(c, 0), 'Tiffin Darbar 63’s listed closing time, 23:00, has passed')
})
