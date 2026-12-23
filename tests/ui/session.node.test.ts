// R21 + R25: the account page's account-change and profile-save notices and the Genie page's guard. Real auth handler with an in-memory
// store and synthetic identities; Node's built-in BroadcastChannel. No database, network, browser or live account.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {createAccountHandler, type AccountStore, type Login} from '../../src/auth/accounts.ts'
import type {EvalSession} from '../../src/auth/eval.ts'
import type {Restaurant, UserContext} from '../../src/domain/types.ts'
import {announceAccountChange, isAccountChange, noticeFor, noticeKind, SESSION_CHANNEL} from '../../app/(genie)/session.ts'
import {SESSION_CHANNEL as genieChannel, accountChanged, begin, empty, profileChanged, receive, request, sessionGuard, WARNINGS, type Shown}
  from '../../app/(genie)/genie/view.ts'

const origin = 'http://127.0.0.1:3000'
const profile = {address:'1 Synthetic Road', city:'Bengaluru', diet:'veg', budget:'500', allergens:''}
const source = (f:string) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8')

function auth() {
  const accounts = new Map<string, Login>(), users = new Map<string, UserContext>(), sessions = new Map<string, EvalSession>()
  const store:AccountStore = {
    async create(login, user, s) { if (accounts.has(login.username)) return false; accounts.set(login.username, login); users.set(user.userId, user); sessions.set(s.digest, s); return true },
    async find(name) { return accounts.get(name) ?? null },
    async start(s) { sessions.set(s.digest, s) },
    async current(digest) { const s = sessions.get(digest); return s ? {profile:users.get(s.userId)!, expiresAt:s.expiresAt} : null },
    async update(digest, user, version) { if (sessions.get(digest)?.userId !== user.userId || users.get(user.userId)?.profileVersion !== version) return false; users.set(user.userId, user); return true },
    async revoke(digest) { sessions.delete(digest) },
  }
  // Same synthetic catalog shape as tests/auth/accounts.node.test.ts.
  const catalog = {async listRestaurants() { return Array.from({length:20}, (_, i) => ({id:'R' + i, city:'Bengaluru', lat:12, lng:77} as Restaurant)) }}
  const handler = createAccountHandler(store, catalog, {now:() => new Date(0)}, origin)
  let cookie = ''
  /** Mirrors the account page: POST the form, read JSON, then decide whether to announce. */
  async function post(fields:Record<string, string>) {
    const res = await handler(new Request(origin + '/api/auth', {method:'POST', headers:{origin, cookie}, body:new URLSearchParams(fields)}))
    const set = res.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]
    const data = await res.json()
    return {status:res.status, data, change:isAccountChange(fields.action, res.status, data), notice:noticeFor(fields.action, res.status, data)}
  }
  return {post, get cookie() { return cookie }}
}

test('only a server-confirmed sign-up, log-in or log-out is an account change', async () => {
  const a = auth()
  const identity = {username:'synthetic_user', password:'synthetic password for tests'}
  const up = await a.post({action:'signup', ...identity, ...profile})
  assert.deepEqual([up.status, up.change], [201, true], 'sign-up')
  const editKey = up.data.editKey
  const save = await a.post({action:'update', editKey, ...profile, budget:'600'})
  assert.deepEqual([save.status, save.change, save.notice], [200, false, 'profile'], 'a profile save keeps the same account, but is announced as a profile change')
  const stale = await a.post({action:'update', editKey, ...profile})
  assert.deepEqual([stale.status, stale.change, stale.notice], [409, false, null], 'stale form')
  const out = await a.post({action:'logout'})
  assert.deepEqual([out.status, out.data.signedOut, out.change], [200, true, true], 'log-out')
  const wrong = await a.post({action:'login', username:identity.username, password:'not the password'})
  assert.deepEqual([wrong.status, wrong.change], [401, false], 'failed log-in')
  const taken = await a.post({action:'signup', ...identity, ...profile})
  assert.deepEqual([taken.status, taken.change], [409, false], 'name taken')
  const bad = await a.post({action:'signup', username:'x', password:'short', ...profile})
  assert.deepEqual([bad.status, bad.change], [400, false], 'invalid')
  const signedOutSave = await a.post({action:'update', editKey, ...profile})
  assert.deepEqual([signedOutSave.status, signedOutSave.change, signedOutSave.notice], [401, false, null], 'save after sign-out')
  const login = await a.post({action:'login', ...identity})
  assert.deepEqual([login.status, login.change], [200, true], 'log-in')
  // Shapes that must never announce, whatever the status.
  for (const [action, status, data] of [['login', 200, null], ['login', 200, 'text'], ['login', 200, []], ['login', 201, login.data],
    ['signup', 200, up.data], ['logout', 200, {}], ['logout', 200, {signedOut:'true'}], ['logout', 400, {error:'AMBIGUOUS_SESSION'}],
    ['login', 200, {error:'X', editKey:'k', profile:{}}], ['update', 200, save.data], ['current', 200, login.data], [undefined, 200, login.data],
    ['login', 429, {error:'SLOW_DOWN'}], ['login', 403, {error:'ORIGIN'}], ['signup', 503, {error:'UNAVAILABLE'}]] as const)
    assert.equal(isAccountChange(action, status, data), false, JSON.stringify([action, status, data]))
})

test('the notice reaches a listener on the Genie channel and never throws', async () => {
  assert.equal(genieChannel, SESSION_CHANNEL, 'one channel name')
  const listener = new BroadcastChannel(SESSION_CHANNEL)
  const received = new Promise<unknown>(resolve => { listener.onmessage = e => resolve((e as MessageEvent).data) })
  assert.equal(announceAccountChange(), true)
  assert.deepEqual(await received, {type:'changed'})
  listener.close()
  assert.equal(announceAccountChange(() => { throw new Error('unsupported') }), false, 'no BroadcastChannel')
  let closed = false
  assert.equal(announceAccountChange(() => ({postMessage() { throw new Error('x') }, close() { closed = true }})), false)
  assert.ok(closed, 'a failed post still closes the channel')
})

test('end to end: a confirmed sign-up or profile save in another tab drops the Genie tab’s late result; a stale save does not', async () => {
  for (const action of ['signup', 'update', 'stale'] as const) {
    const guard = sessionGuard()
    let shown:Shown = begin(empty, 'show menu')
    // The Genie page listener: bump the epoch first, then clear (page.tsx accountChange).
    const genie = new BroadcastChannel(SESSION_CHANNEL)
    let payload:unknown
    const notified = new Promise<void>(resolve => { genie.onmessage = e => {
      payload = (e as MessageEvent).data
      guard.change(); shown = noticeKind(payload) === 'profile' ? profileChanged() : accountChanged(); resolve() } })
    let push!:(line:string)=>void, end!:()=>void
    const body = new ReadableStream<Uint8Array>({start(c) { push = l => c.enqueue(new TextEncoder().encode(l + '\n')); end = () => c.close() }})
    const turn = guard.begin()!
    const pending = request({fetch:async () => new Response(body, {status:200}), message:'show menu', cursor:'c', signal:turn.signal,
      deadlineMs:5000, current:turn.current, receive:e => { shown = receive(shown, e) }})
    await new Promise(r => setTimeout(r, 5))
    // Account page in another tab: sign up first, then (for update/stale) save the profile.
    const a = auth()
    let reply = await a.post({action:'signup', username:'synthetic_' + action, password:'synthetic password for tests', ...profile})
    let notice = noticeFor('signup', reply.status, reply.data)
    if (action !== 'signup') {
      const editKey = action === 'stale' ? 'not-the-current-key' : reply.data.editKey
      reply = await a.post({action:'update', editKey, ...profile, allergens:'peanut', budget:'700'})
      notice = noticeFor('update', reply.status, reply.data)
    }
    const announced = notice ? announceAccountChange(undefined, notice) : false
    if (announced) await notified
    push(JSON.stringify({type:'text', text:'LATE RESULT'}))
    push(JSON.stringify({type:'cart', cart:null}))
    push(JSON.stringify({type:'done', cursor:'d', model:true, checkout:false, useHistory:false}))
    end()
    const result = await pending
    turn.end()
    genie.close()
    if (action === 'signup') {
      assert.deepEqual(payload, {type:'changed'})
      assert.equal(result, null, 'the late result is dropped')
      assert.deepEqual(shown, empty)
    } else if (action === 'update') {
      assert.equal(reply.status, 200)
      assert.deepEqual(payload, {type:'profile'}, 'no profile, allergy or account data in the notice')
      assert.equal(result, null, 'a result computed for the old profile is dropped')
      assert.deepEqual(shown, profileChanged())
      assert.equal(shown.warning, 'profile')
      assert.doesNotMatch(WARNINGS.profile, /peanut|allerg|700|budget/i)
    } else {
      assert.notEqual(reply.status, 200)
      assert.equal(announced, false, 'an unconfirmed save is not announced')
      assert.notEqual(result, null, 'without a notice the request completes normally')
      assert.ok(shown.rows.some(r => r.type === 'text' && r.text === 'LATE RESULT'))
    }
  }
})

test('profile notice: only a confirmed update; receiver treats anything but an exact profile notice as an account change', () => {
  const view = {editKey:'k', profile:{city:'Bengaluru'}, unsupported:[]}
  assert.equal(noticeFor('update', 200, view), 'profile')
  for (const [action, status, data] of [['update', 201, view], ['update', 409, {error:'STALE'}], ['update', 200, {error:'X', ...view}],
    ['update', 200, {profile:{}}], ['update', 200, null], ['update', 200, [view]], ['save', 200, view]] as const)
    assert.equal(noticeFor(action, status, data), null, JSON.stringify([action, status]))
  assert.equal(noticeFor('login', 200, view), 'changed')
  assert.equal(noticeKind({type:'profile'}), 'profile')
  for (const d of [{type:'changed'}, {type:'profile', allergens:['peanut']}, 'profile', null, undefined, [{type:'profile'}], {}])
    assert.equal(noticeKind(d), 'changed', JSON.stringify(d))
  let sent:unknown
  assert.equal(announceAccountChange(() => ({postMessage(m) { sent = m }, close() {}}), 'profile'), true)
  assert.deepEqual(sent, {type:'profile'})
  assert.equal(begin(profileChanged(), '').warning, 'profile', 'the notice survives the refresh sync start')
})

test('the account page announces only after a confirmed reply, and the Genie page listens on the same guard', () => {
  const account = source('app/(genie)/account/page.tsx')
  const at = account.indexOf('const notice=noticeFor(body.get(\'action\'),res.status,data)\n      if (notice) announceAccountChange(undefined,notice)')
  assert.ok(at > 0, 'announce is gated by noticeFor on the server reply')
  assert.equal(account.split('announceAccountChange(').length - 1, 1, 'exactly one call site')
  assert.ok(at > account.indexOf('if (!res.ok) {'), 'after the failure branch returns')
  assert.ok(at < account.indexOf('} catch {setMessage(messages.UNAVAILABLE)}'), 'inside the try: a network error never announces')
  const genie = source('app/(genie)/genie/page.tsx')
  assert.match(genie, /new BroadcastChannel\(SESSION_CHANNEL\)/)
  assert.match(genie, /channel\.onmessage=e=>accountChange\(noticeKind\(e\.data\)\)/)
  assert.match(genie, /guard\.change\(\)\s*setBusy\(false\)\s*setShown\(kind==='profile'\?profileChanged\(\):accountChanged\(\)\)/)
})
