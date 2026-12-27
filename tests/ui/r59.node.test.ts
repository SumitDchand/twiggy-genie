// R59: navigation, Orders, Review order, Stop, the voice player's close button and the guest-diet review wording.
// Pure helpers and the real chat route on the in-memory repo; synthetic users; nothing is ordered for real.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {activeTab, TABS} from '../../app/(genie)/nav.ts'
import {addedLine, filterOrders, itemsLine, pickOrder, summaryLine} from '../../app/(genie)/orders/list.ts'
import {cartMatches, reviewState} from '../../app/(genie)/genie/review.ts'
import {begin, checkLines, empty, receive, request, sessionGuard, settle, stopped, stoppedText, stopSynced, type Shown} from '../../app/(genie)/genie/view.ts'
import {cartFrame} from '../../src/agent/availability.ts'
import {createChat, type Session} from '../../src/agent/chat.ts'
import type {Cart, GenieModel, Summary} from '../../src/agent/contract.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {orderEntry, type OrderEntry} from '../../src/domain/orders.ts'
import type {OrderRecord} from '../../src/domain/checkout-types.ts'
import type {Dish, Restaurant, UserContext} from '../../src/domain/types.ts'
import {createOrdersRoute} from '../../src/server/ordersRoute.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {add, menu} from '../agent/fixture.ts'

const src = (f:string) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8')
const json = (f:string) => JSON.parse(src(f))

/* ---------- navigation ---------- */

test('R59 nav: four tabs; the active one follows the path, query and trailing slash ignored', () => {
  assert.deepEqual(TABS.map(t => [t.label, t.href]), [['Genie', '/genie'], ['Orders', '/orders'], ['Group', '/group'], ['Profile', '/account']])
  assert.equal(activeTab('/genie'), 'genie')
  assert.equal(activeTab('/genie?view=review'), 'genie')
  assert.equal(activeTab('/orders/'), 'orders')
  assert.equal(activeTab('/group#token'), 'group')
  assert.equal(activeTab('/account'), 'profile')
  assert.equal(activeTab('/'), null)
  assert.equal(activeTab('/genieish'), null, 'a prefix must end at a path segment')
  const nav = src('app/(genie)/MainNav.tsx')
  assert.match(nav, /aria-label="Main"/)
  assert.match(nav, /aria-current=\{[^}]*'page'/)
  const css = src('app/(genie)/nav.module.css')
  assert.match(css, /min-height:\s*2\.5rem/, 'desktop targets ≥ 40px (WCAG 2.5.8 asks for 24px)')
  assert.match(css, /env\(safe-area-inset-bottom\)/, 'the phone bar clears the home indicator')
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'theme tokens only, so both themes keep their contrast')
})

/* ---------- Orders ---------- */

const NOW = new Date('2026-12-27T08:00:00Z')
function record(id:string, minutesAgo:number, extra:Partial<OrderRecord> = {}):OrderRecord {
  return {id, userId:'u1', confirmationId:'c-' + id, restaurantId:'R001', restaurantName:'Tiffin Darbar 63',
    items:[{dish_id:'D0001', name:'Chilli Paneer', quantity:2, unit_price:286, line_total:572}, {dish_id:'D0002', name:'Veg Hakka Noodles', quantity:1, unit_price:286, line_total:286}],
    total:858, delivery:{label:'1 Synthetic Road', lat:12.9, lng:77.6, source:'profile'}, prepMinutes:15, travelMinutes:20, etaMinutes:35,
    placedAt:new Date(NOW.getTime() - minutesAgo * 60_000), cancelledAt:null, ...extra}
}
const me = {userId:'u1', name:'Testuser'}

test('R59 orders: active and past, personal and group, with who added what (names only, no user ids)', () => {
  const personal = orderEntry(record('o1', 5), NOW, me, null)
  assert.equal(personal.type, 'personal'); assert.equal(personal.active, true)
  const delivered = orderEntry(record('o2', 600), NOW, me, null)
  assert.equal(delivered.status, 'DELIVERED'); assert.equal(delivered.active, false)
  const cancelled = orderEntry(record('o3', 3, {cancelledAt:new Date(NOW.getTime() - 60_000)}), NOW, me, null)
  assert.equal(cancelled.status, 'CANCELLED'); assert.equal(cancelled.active, false)
  const group = orderEntry(record('o4', 2), NOW, me, {members:[{userId:'g-b', displayName:'Test Guest B'}],
    items:[{userId:'g-b', displayName:'Test Guest B', dishId:'D0001', quantity:1}]})
  assert.equal(group.type, 'group')
  assert.deepEqual(group.group!.people.map(p => [p.name, p.host]), [['Testuser', true], ['Test Guest B', false]])
  assert.equal(addedLine(group, 'D0001'), 'You 1 · Test Guest B 1', 'the host gets what remains of a line')
  assert.equal(addedLine(group, 'D0002'), 'You 1')
  assert.doesNotMatch(JSON.stringify(group), /g-b|"u1"/, 'no user id in what the page gets')
  const all = [personal, delivered, cancelled, group]
  assert.deepEqual(filterOrders(all, 'all').active.map(o => o.order_id), ['o1', 'o4'])
  assert.deepEqual(filterOrders(all, 'group').active.map(o => o.order_id), ['o4'])
  assert.deepEqual(filterOrders(all, 'personal').past.map(o => o.order_id), ['o2', 'o3'])
  assert.equal(summaryLine(2, 2), '2 active · 2 past orders')
  assert.equal(summaryLine(0, 1), '1 past order')
  assert.equal(summaryLine(0, 0), 'No orders yet')
  assert.equal(pickOrder(all, 'o2')?.order_id, 'o2', '?order= opens that order')
  assert.equal(pickOrder(all, 'missing')?.order_id, 'o1', 'else the newest active one')
  assert.equal(itemsLine(personal), '2 × Chilli Paneer, 1 × Veg Hakka Noodles')
})

test('R59 GET /api/orders: GET only, same origin, signed in, own orders only, no-store', async () => {
  const origin = 'http://127.0.0.1:3291'
  const stored = [{record:record('mine', 5), group:null}, {record:record('theirs', 5, {userId:'u2'}), group:null}]
  const route = (o:Partial<Parameters<typeof createOrdersRoute>[0]> = {}) => createOrdersRoute({origin, checkout:true,
    account:async () => me, list:async () => stored, now:() => NOW, ...o})
  const get = (r:ReturnType<typeof route>, init:RequestInit = {}) => r(new Request(origin + '/api/orders', init))
  assert.equal((await get(route(), {method:'POST'})).status, 405)
  assert.equal((await get(route(), {headers:{'sec-fetch-site':'cross-site'}})).status, 403)
  assert.equal((await get(route(), {headers:{origin:'https://elsewhere.example'}})).status, 403)
  assert.equal((await get(route({account:async () => null}))).status, 401)
  assert.equal((await get(route({origin:undefined}))).status, 503)
  const off = await get(route({checkout:false}))
  assert.deepEqual(await off.json(), {checkout:false, orders:[]})
  const ok = await get(route())
  assert.equal(ok.headers.get('cache-control'), 'private, no-store')
  const body = await ok.json() as {orders:OrderEntry[]}
  assert.deepEqual(body.orders.map(o => o.order_id), ['mine'], 'another account’s order never appears')
  assert.equal((await get(route({list:async () => { throw new Error('db down') }}))).status, 503)
})

/* ---------- Review order ---------- */

const line = (dish_id:string, quantity:number, price = 286) => ({dish_id, name:dish_id, quantity, unit_price:price, line_total:price * quantity})
const summary = (items = [line('D0001', 1), line('D0002', 1)]):Summary => ({items, total:items.reduce((s, i) => s + i.line_total, 0), eta:35,
  address:'1 Synthetic Road', expires:'2026-12-27T08:10:00Z', reasons:[], restaurant:'Tiffin Darbar 63'})
const cartOf = (items = [line('D0001', 1), line('D0002', 1)]):Cart => ({version:3, items, total:items.reduce((s, i) => s + i.line_total, 0), blocked:false, budget:2000,
  restrictions:{saved:{diet:'veg', allergens:[], unknown:false, acknowledged:false}, chat:{diets:[], allergens:[], unverified:false}, blockedItems:[]}})

test('R59 review states: preparing → ready → placing → placed, from the streamed rows only', () => {
  const press = [{type:'user', text:'checkout', label:'Review order'}] as Shown['rows']
  assert.deepEqual(reviewState(press, 0, cartOf(), true), {kind:'preparing'})
  const withPreview = [...press, {type:'preview', summary:summary(), again:false, checks:null}, {type:'text', text:'Reply yes to place it.'}] as Shown['rows']
  assert.equal(reviewState(withPreview, 0, cartOf(), false).kind, 'ready')
  const placing = [...withPreview, {type:'user', text:'yes'}] as Shown['rows']
  assert.equal(reviewState(placing, 0, cartOf(), true).kind, 'placing')
  const placed = [...placing, {type:'order', order_id:'ORD-1'}] as Shown['rows']
  assert.deepEqual(reviewState(placed, 0, cartOf([]), false), {kind:'placed', summary:summary(), orderId:'ORD-1'})
  const again = [...placing, {type:'preview', summary:{...summary(), reasons:['OVER_BUDGET']}, again:true, checks:null}] as Shown['rows']
  const second = reviewState(again, 0, cartOf(), false)
  assert.ok(second.kind === 'ready' && second.again, 'over budget: Confirm again')
})

test('R59 review: a cart that changes after the review must be reviewed again; problems show Genie’s own words', () => {
  const rows = [{type:'user', text:'checkout'}, {type:'preview', summary:summary(), again:false, checks:null}] as Shown['rows']
  const friend = cartOf([line('D0001', 1), line('D0002', 1), line('D0003', 1)])
  assert.equal(reviewState(rows, 0, friend, false).kind, 'changed')
  assert.equal(cartMatches(summary(), cartOf([line('D0001', 2), line('D0002', 1)])), false, 'a quantity change counts')
  assert.equal(cartMatches(summary(), null), false)
  const refused = [{type:'user', text:'checkout'}, {type:'text', text:'Your cart is empty.'}] as Shown['rows']
  assert.deepEqual(reviewState(refused, 0, cartOf([]), false), {kind:'problem', text:'Your cart is empty.'})
  const said = [...rows, {type:'user', text:'yes'}, {type:'text', text:'That review expired. Say checkout to review it again.'}] as Shown['rows']
  assert.deepEqual(reviewState(said, 0, cartOf(), false), {kind:'problem', text:'That review expired. Say checkout to review it again.'})
})

test('R59 review page: real data and safeguards in the component source (no invented fee, host-only group placement)', () => {
  const page = src('app/(genie)/genie/ReviewOrder.tsx')
  assert.match(page, /no delivery fee, tax or payment is added/)
  assert.match(page, /onPlace\(state\.kind === 'ready' && state\.again\)/)
  assert.match(page, /Only you, the host, can place this order\. Each person’s dishes were checked against their own saved diet and allergies\. Your delivery address, budget and allergy rules apply to the whole order\./)
  assert.match(page, /Estimated delivery time \(ETA\)/)
  assert.doesNotMatch(page, /\bsafe\b/i)
  const genie = src('app/(genie)/genie/page.tsx')
  assert.match(genie, /onPlace=\{again=>void send\('yes'/, 'Place order sends the same “yes” as the chat card')
  assert.match(genie, /void send\('checkout','Review order','review'\)/)
  assert.match(src('src/agent/chat.ts'), /data\.get\('from'\)==='review'&&message==='checkout'/, 'the flag only travels with the exact command')
  const css = src('app/(genie)/genie/review.module.css')
  assert.match(css, /@media\(max-width:52rem\)\{[\s\S]*\.grid \{grid-template-columns:1fr\}/, 'one column on phones')
})

test('R59 guest-diet lines: the review says they were held to the guest’s diet, never that they fit yours', () => {
  const lines = checkLines({diet:'veg', allergens:[], chatOnly:false, guestDiet:1}).join(' ')
  assert.match(lines, /your own dishes fit your saved diet \(vegetarian\)\. 1 dish your group added is outside it/)
  assert.doesNotMatch(lines, /no item conflicts with your saved diet/)
  const plain = checkLines({diet:'veg', allergens:[], chatOnly:false}).join(' ')
  assert.match(plain, /no item conflicts with your saved diet \(vegetarian\)/)
  const frame = {type:'cart', cart:{...cartOf(), restrictions:{...cartOf().restrictions, guestDiet:['D0001']}}}
  assert.ok(cartFrame(frame), 'a well-formed guestDiet passes')
  assert.equal(cartFrame({type:'cart', cart:{...cartOf(), restrictions:{...cartOf().restrictions, guestDiet:['<x>']}}}), undefined, 'a malformed one is rejected')
})

/* ---------- Stop ---------- */

test('R59 Stop aborts only the request in flight; its late events are never shown; the session stays usable', async () => {
  const g = sessionGuard()
  assert.equal(g.stop(), false, 'nothing to stop')
  let shown:Shown = begin(empty, 'veg biryani')
  let push!:(line:string) => void
  const body = new ReadableStream<Uint8Array>({start(c) { push = l => c.enqueue(new TextEncoder().encode(l + '\n')) }})
  const turn = g.begin()!
  const pending = request({fetch:async () => new Response(body, {status:200}), message:'veg biryani', cursor:'c', signal:turn.signal,
    deadlineMs:5000, current:turn.current, receive:e => { shown = receive(shown, e) }})
  await new Promise(r => setTimeout(r, 5))
  push(JSON.stringify({type:'trace', tool:'search_restaurants', status:'calling'}))
  await new Promise(r => setTimeout(r, 5))
  assert.equal(g.stop(), true)
  push(JSON.stringify({type:'text', text:'late reply after Stop'}))
  assert.equal(await pending, null, 'the page drops the stopped request’s result')
  turn.end()
  assert.ok(!shown.rows.some(r => r.type === 'text' && r.text.includes('late reply')), 'a late event is not shown')
  assert.ok(turn.current(), 'Stop is not an account change')
  shown = stopped(shown)
  assert.ok(shown.rows.some(r => r.type === 'trace' && r.status === 'unknown'), 'a running step shows as not confirmed')
  assert.ok(!shown.rows.some(r => r.type === 'trace' && r.status === 'calling'))
  assert.deepEqual(shown.rows.at(-1), {type:'stopped', synced:null})
  assert.deepEqual(stopSynced(shown, true).rows.at(-1), {type:'stopped', synced:true})
  assert.ok(g.begin(), 'the next message can start')
})

test('R59 the stop note never says that something already done was undone', () => {
  for (const s of [null, true, false] as const) {
    const t = stoppedText(s)
    assert.match(t, /^Stopped\. Anything Genie had already finished, such as a cart change or an order, still stands/)
    assert.doesNotMatch(t, /undone|reverted|cancel+ed|rolled back|nothing (?:was|happened)/i)
  }
  assert.match(stoppedText(false), /refresh it before continuing, and check Orders/)
})

test('R59 Stop control: visible text, accessible name, Escape, and resync with retry in the page source', () => {
  const page = src('app/(genie)/genie/page.tsx')
  assert.match(page, /\{busy&&working\?<button type="button" className=\{s\.stopButton\} onClick=\{stopTurn\} aria-label="Stop Genie’s response"/)
  assert.match(page, /<Icon name="square" size=\{15\}\/>Stop<\/button>/, 'a visible word, not only an icon')
  assert.match(page, /e\.key==='Escape'&&working/)
  assert.match(page, /for \(const wait of \[250,600,1200,2500,4000\]\)/, 'a busy server (the stopped turn finishing) is retried')
  assert.match(page, /if \(quiet\.current\) return/, 'a stopped turn is not read aloud')
})

// A real chat route: the turn's cart write commits, then the person presses Stop while the turn is still running.
function chatWorld() {
  const origin = 'http://127.0.0.1:3000'
  const base:UserContext = json('src/domain/examples/slice1.json').fixture_users.u_example
  const user = {...base, userId:'stop-user', diet:'veg', allergens:[], budget:2000} as UserContext
  const restaurants:Restaurant[] = json('twiggy_genie_v1/restaurants.json'), dishes:Dish[] = json('twiggy_genie_v1/dishes.json')
  const repo = makeMemoryRepo({users:[user], restaurants, dishes})
  const registry = createMcpToolHandler({commerce:createCommerceService(repo), checkout:createCheckoutService(repo, {now:() => new Date(NOW)})})
  let hold:{release:() => void, wait:Promise<void>}|null = null
  let added = false
  const model:GenieModel = {async decide({message}) {
    if (message === 'show menu') return menu
    if (message.startsWith('add ')) return {...add, dish_id:message.slice(4)}
    return {tool:'view_cart'}
  }}
  const handler = createChat({origin, model, now:() => NOW.getTime(), session:async () => ({key:'stop-k', profileVersion:user.profileVersion,
    expires:NOW.getTime() + 600_000, userId:user.userId,
    async open() { return {checkout:true, async close() {}, async call(name:string, args:Record<string, unknown>) {
      const r = await registry.call(user, name, args)
      if (name === 'add_to_cart' && !r!.isError) added = true
      // After the write has committed, the turn stalls on its next read until the test lets it go.
      if (added && name === 'view_cart' && hold) await hold.wait
      return {isError:r!.isError, data:r!.structuredContent}
    }}}}) as Session})
  const post = (fields:Record<string, string>, signal?:AbortSignal) => handler(new Request(origin + '/api/chat', {method:'POST', signal,
    headers:{origin, 'content-type':'application/x-www-form-urlencoded'}, body:new URLSearchParams(fields)}))
  const pause = () => { let release!:() => void; const wait = new Promise<void>(r => { release = r }); hold = {release, wait}; return hold }
  return {post, pause, added:() => added}
}

test('R59 Stop after a committed cart change: nothing is rolled back, a late reply is dropped, and the resync shows the real cart', async () => {
  const w = chatWorld()
  const guard = sessionGuard()
  const fetcher = (signal?:AbortSignal):typeof fetch => async (_u, init) => w.post(Object.fromEntries(new URLSearchParams(String(init!.body))), signal)
  // Sync, so the page has a cursor.
  let shown:Shown = empty
  let t = guard.begin()!
  let r = await request({fetch:fetcher(), message:'', cursor:'', signal:t.signal, deadlineMs:5000, current:t.current, receive:e => { shown = receive(shown, e) }})
  t.end(); assert.equal(r?.kind, 'ready'); shown = settle(shown, '', r!)
  let cursor = r!.kind === 'ready' ? r!.ready.cursor : ''
  // The menu first (as in genieView.node.test.ts), then an add; the turn stalls on a read after the committed write.
  t = guard.begin()!
  shown = begin(shown, 'show menu')
  r = await request({fetch:fetcher(), message:'show menu', cursor, signal:t.signal, deadlineMs:5000, current:t.current, receive:e => { shown = receive(shown, e) }})
  t.end(); assert.equal(r?.kind, 'ready'); shown = settle(shown, 'show menu', r!)
  cursor = r!.kind === 'ready' ? r!.ready.cursor : ''
  const choice = shown.rows.find(x => x.type === 'choices')
  assert.ok(choice?.type === 'choices' && choice.choices.length)
  const dishId = choice.choices[0].id
  const gate = w.pause()
  t = guard.begin()!
  shown = begin(shown, 'add ' + dishId)
  const pending = request({fetch:fetcher(t.signal), message:'add ' + dishId, cursor, signal:t.signal, deadlineMs:5000, current:t.current,
    receive:e => { shown = receive(shown, e) }})
  for (let i = 0; i < 100 && !w.added(); i++) await new Promise(r2 => setTimeout(r2, 5))
  assert.ok(w.added(), 'the cart write committed before Stop')
  assert.equal(guard.stop(), true)
  assert.equal(await pending, null)
  t.end()
  gate.release() // the server turn now notices the abort, keeps what it committed and releases its lease
  shown = stopped(shown)
  // The old cursor is gone (an interrupted turn issues none): a message must wait for the resync.
  let next = await w.post({message:'show cart', cursor})
  assert.equal(next.status, 409, 'no message runs on the stopped turn’s cursor')
  // The resync (as afterStop does, retrying while the server finishes) returns the authoritative cart.
  let synced:Awaited<ReturnType<typeof request>> = null
  for (let i = 0; i < 20 && synced?.kind !== 'ready'; i++) {
    await new Promise(r2 => setTimeout(r2, 20))
    t = guard.begin()!
    shown = {...shown, from:shown.rows.length, turnCart:null}
    synced = await request({fetch:fetcher(), message:'', cursor:'', signal:t.signal, deadlineMs:5000, current:t.current, receive:e => { shown = receive(shown, e) }})
    t.end()
  }
  assert.equal(synced?.kind, 'ready')
  shown = stopSynced(settle(shown, '', synced!), true)
  assert.deepEqual(shown.cart?.items.map(i => [i.dish_id, i.quantity]), [[dishId, 1]], 'the committed add still stands')
  assert.ok(shown.rows.some(r2 => r2.type === 'stopped' && r2.synced === true), 'the transcript and the stop note are kept')
  next = await w.post({message:'show cart', cursor:synced!.kind === 'ready' ? synced!.ready.cursor : ''})
  assert.equal(next.status, 200, 'the person can continue')
  await next.text()
})

/* ---------- voice player ---------- */

test('R59 the reply player closes: it stops playback, keeps the chat and the Voice responses setting', () => {
  const panel = src('app/(genie)/genie/VoicePanel.tsx')
  assert.match(panel, /<button type="button" className=\{s\.playingClose\} aria-label="Stop and close the reply player"/)
  const page = src('app/(genie)/genie/page.tsx')
  const close = page.match(/onClose=\{\(\)=>\{hush\(\);setVoiceNote\([^}]*\}\}/)?.[0] ?? ''
  assert.ok(close, 'the page passes a close handler')
  assert.doesNotMatch(close, /setAloud|savePrefs|setShown|turnOff/, 'it does not change the setting or the chat')
  assert.match(close, /Voice responses are still on/)
  assert.match(src('app/(genie)/genie/genie.module.css'), /\.page \.playingClose \{flex:none;width:2rem;min-height:2rem/, 'a 32px target (WCAG 2.5.8 asks for 24px)')
})

/* ---------- homepage card and password toggle ---------- */

test('R59 homepage approval card spells out ETA and keeps the ₹2,000 second yes', () => {
  const home = src('app/(genie)/page.tsx')
  assert.match(home, /'You approve every order', 'Preview items, total and estimated delivery time \(ETA\)\. Nothing is ordered until you approve; over ₹2,000 needs a second yes\.'/)
  assert.match(src('src/domain/checkout-types.ts'), /ABOVE_THRESHOLD_RUPEES: 2000,\s+\/\/ brief p\.3 M5: strictly greater than ₹2,000/, '“over” matches the rule')
})

test('R59 inline budget increase follows the reference: outlined section, pill in the heading, one row, current → new', async () => {
  const {parseBudget, suggestedBudget} = await import('../../app/(genie)/group/live.ts')
  const bar = src('app/(genie)/genie/BudgetBar.tsx'), css = src('app/(genie)/genie/genie.module.css'), theme = src('app/global.css')
  // Opened only by the + (never a dialog); while open the section is marked, the pill joins the heading, the meter steps aside.
  assert.match(bar, /data-editing=\{open \|\| undefined\}/)
  assert.match(bar, /\{open && reached && <span className=\{s\.reachedPill\}>Budget reached<\/span>\}/)
  assert.match(bar, /\{!open && <><div className=\{s\.bar\} role="meter"/)
  assert.doesNotMatch(bar, /role="dialog"|<dialog|window\.(confirm|prompt)/)
  // One row: label, ₹ field, Cancel, Apply; then "Current: ₹x → New: ₹y" (the arrow is read as "to").
  const form = bar.slice(bar.indexOf('{open && <form'), bar.indexOf('</form>'))
  const order = ['>Increase budget</label>', '₹</span>', '>Cancel</button>', "'Apply'}</button>", 'Current: <b>', '> to </span>', 'New: <b>']
  assert.deepEqual(order.map(t => form.indexOf(t) >= 0), order.map(() => true), 'every part is there')
  assert.deepEqual([...order.map(t => form.indexOf(t))].sort((a, b) => a - b), order.map(t => form.indexOf(t)), 'in the reference order')
  assert.match(form, /aria-describedby=\{id \+ '-change ' \+ id \+ '-help'\}/, 'the field is described by current → new and the profile note')
  assert.match(form, /Saved to your delivery profile only when you tap Apply\./)
  // The suggestion starts formatted, and the preview reads it the way Apply will.
  assert.match(bar, /setDraft\(suggestedBudget\(total, budget\)\.toLocaleString\('en-IN'\)\)/)
  assert.equal(suggestedBudget(1500, 1500), 2000)
  assert.deepEqual(parseBudget('2,000', 1500), {ok:true, amount:2000})
  assert.equal(parseBudget('1,200', 1500).ok, false, 'not above the current budget: New shows “—” and Apply explains')
  // Styling with theme tokens only; a narrow cart wraps the label above the field instead of clipping.
  assert.match(css, /\.budget\[data-editing\] \{border-color:var\(--brand\)/)
  assert.match(css, /@container \(max-width:21rem\) \{\s*\.budget \.budgetEdit \{grid-template-columns:minmax\(0,1fr\) auto auto\}/)
  for (const t of ['--danger-soft', '--danger-line', '--danger-ink']) assert.equal(theme.split(t + ':').length - 1, 2, t + ' in light and dark')
})

test('R59 the “Preview all items” chip opens Review order (the same view as the cart button), never a placement', () => {
  const page = src('app/(genie)/genie/page.tsx')
  assert.match(page, /onClick=\{\(\)=>\{if \(text===PREVIEW_ALL&&ready\?\.checkout&&cart\?\.items\.length\) openReview\(\); else void send\(text\)\}\}/)
  // openReview sends only the exact "checkout" command from the review page; Place order is a separate button there.
  assert.match(page, /function openReview\(\) \{[\s\S]{0,200}send\('checkout','Review order','review'\)/)
})

/* ---------- R59 nav board, finished: Profile sections and the Group tab without a link ---------- */

test('R59 Profile: section links, a summary, titled sections in one form (one save), and Account with Log out', () => {
  const page = src('app/(genie)/account/page.tsx'), review = src('app/(genie)/genie/ReviewOrder.tsx')
  assert.match(page, /<nav aria-label="Profile sections"/)
  for (const id of ['profile', 'delivery', 'budget', 'food', 'account']) {
    assert.match(page, new RegExp(`\\{id:'${id}', label:`), id + ' is a section link')
    assert.match(page, new RegExp(`id="${id}"`), id + ' exists on the page')
  }
  assert.match(page, /aria-current=\{hash===x\.id\?'location':undefined\}/)
  // Review order's Edit links land on real sections.
  for (const id of [...review.matchAll(/href="\/account#(\w+)"/g)].map(m => m[1])) assert.match(page, new RegExp(`id="${id}"`), '#' + id)
  // One form still sends every profile field together (the server saves them as one edit with the edit key).
  const form = page.slice(page.indexOf("{mode==='update'?<>"), page.indexOf("</>:<fieldset disabled={busy}>"))
  for (const name of ['address', 'city', 'budget', 'diet', 'allergens', 'allergenAck']) assert.match(form, new RegExp(`name="${name}"`), name)
  assert.equal(form.split('<form').length - 1, 0, 'no nested or separate forms inside the sections')
  assert.match(page, /<section id="account" aria-labelledby="account-title"[\s\S]{0,600}name="action" value="logout"/)
  assert.match(page, /An order over it needs a second yes before it’s placed\. A group order uses the host’s budget\./)
  // An Edit link puts the cursor in that section's first field once the profile has loaded.
  assert.match(page, /if \(EDITABLE\.has\(hash\)\) target\?\.querySelector<HTMLElement>\('input:not\(\[type=hidden\]\),select'\)\?\.focus/)
})

test('R59 Group tab without a link: this tab’s open link opens directly; expired or junk links are ignored', async () => {
  const {liveLink} = await import('../../app/(genie)/group/link.ts')
  const token = 'A'.repeat(43), url = 'http://127.0.0.1:3291/group#' + token
  const now = Date.UTC(2026, 11, 27, 8)
  assert.equal(liveLink(JSON.stringify({url, expiresAt:new Date(now + 60_000).toISOString()}), now)?.token, token)
  assert.equal(liveLink(JSON.stringify({url, expiresAt:new Date(now - 1).toISOString()}), now), null, 'expired')
  assert.equal(liveLink('not json, no link', now), null)
  assert.equal(liveLink(null, now), null)
  const hub = src('app/(genie)/group/GroupHub.tsx'), page = src('app/(genie)/group/page.tsx')
  assert.match(page, /: !token \? <GroupHub\/>/)
  assert.doesNotMatch(page, /This link is incomplete/)
  assert.match(hub, /window\.location\.replace\('\/group#' \+ mine\.token\)/, 'replace, so Back does not bounce')
  assert.match(hub, /Each person’s dishes are checked against their own saved diet and\s+allergies; your delivery address, budget and allergy rules apply to the whole order\./)
})

test('R59 group route “mine”: the host’s own open group (restaurant and time only), nothing for others, 401 signed out', async () => {
  const {createGroupRoute} = await import('../../src/server/groupRoute.ts')
  const origin = 'http://g.test'
  const users:Record<string, UserContext> = {host:{userId:'host'} as UserContext, other:{userId:'other'} as UserContext}
  const route = createGroupRoute({origin, service:{} as never, user:async req => users[req.headers.get('x-who') ?? ''] ?? null,
    mine:async me => me.userId === 'host' ? {restaurant:'Chaat Hub 1', expiresAt:'2026-12-27T09:00:00.000Z'} : null})
  const call = (who:string) => route(new Request(origin + '/api/group', {method:'POST', headers:{origin, 'content-type':'application/json', 'x-who':who}, body:JSON.stringify({action:'mine'})}))
  const host = await call('host')
  assert.equal(host.status, 200)
  assert.deepEqual(await host.json(), {hosting:true, restaurant:'Chaat Hub 1', expiresAt:'2026-12-27T09:00:00.000Z'})
  assert.deepEqual(await (await call('other')).json(), {hosting:false})
  assert.equal((await call('nobody')).status, 401)
})
