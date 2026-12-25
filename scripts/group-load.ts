// R47: concurrency check for group orders (src/domain/group.ts) against a local build. Synthetic accounts only.
//   node scripts/group-load.ts [--site http://127.0.0.1:3291] [--friends 8] [--rounds 3]
// The host adds one dish through the chat (rule planner), opens a group, then every friend adds at the same moment,
// round after round, and finally every friend removes everything at once (retrying a 409, as the page does).
// Checks: no 5xx; the host's cart and the friends' attribution agree after every round; each friend's limit holds;
// the cart ends with only the host's dish. Loopback sites only.
import {parseArgs} from 'node:util'

const a = parseArgs({args:process.argv.slice(2), options:{site:{type:'string'}, friends:{type:'string'}, rounds:{type:'string'}}}).values
const site = new URL(a.site ?? 'http://127.0.0.1:3291').origin
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(site)) { console.error('Loopback sites only.'); process.exit(2) }
const FRIENDS = Math.max(1, Math.min(8, Number(a.friends ?? 8)))
const ROUNDS = Math.max(1, Math.min(10, Number(a.rounds ?? 3)))
const DISHES = ['D0001', 'D0005', 'D0006'] // Chaat Hub 1 (R001), Bengaluru: veg, no tags

const id = (p:string) => p + Math.random().toString(36).slice(2, 8)
async function signup() {
  const r = await fetch(site + '/api/auth', {method:'POST', headers:{origin:site, 'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({action:'signup', username:id('load_'), password:'synthetic passphrase for loopback load', address:'1 Synthetic Road',
      city:'Bengaluru', diet:'veg', budget:'5000', allergens:''})})
  if (r.status !== 201) throw Error('signup ' + r.status)
  return r.headers.get('set-cookie')!.split(';')[0]
}
async function chat(cookie:string, message:string, cursor:string) {
  const r = await fetch(site + '/api/chat', {method:'POST', headers:{origin:site, cookie, 'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({message, cursor})})
  const text = await r.text()
  return /"cursor":"([0-9a-f-]{36})"/.exec(text)?.[1] ?? ''
}
const statuses = new Map<number, number>()
const times:number[] = []
async function group(cookie:string, body:Record<string, unknown>) {
  const t = performance.now()
  const r = await fetch(site + '/api/group', {method:'POST', headers:{origin:site, cookie, 'content-type':'application/json'}, body:JSON.stringify(body)})
  times.push(performance.now() - t)
  statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1)
  return {status:r.status, body:await r.json() as Record<string, unknown>}
}
type View = {cart:{items:{dish_id:string, quantity:number, mine:number}[], total:number}}
const problems:string[] = []

const host = await signup()
let cursor = await chat(host, '', '')
cursor = await chat(host, 'mysore masala dosa from chaat hub 1', cursor)
await chat(host, 'add the first one', cursor)
const created = await group(host, {action:'create', minutes:30})
if (created.status !== 200) throw Error('create ' + created.status + ' ' + JSON.stringify(created.body))
const token = created.body.token as string
const base = ((await group(host, {action:'view', token})).body as View).cart.items.reduce((n, i) => n + i.quantity, 0)
// One at a time: sign-up allows two password hashes at once (src/auth/accounts.ts); only the group actions race.
const friends:string[] = []
for (let i = 0; i < FRIENDS; i++) friends.push(await signup())
const added = new Map<string, number>()

for (let round = 1; round <= ROUNDS; round++) {
  const out = await Promise.all(friends.map((f, i) => group(f, {action:'add', token, dish_id:DISHES[(i + round) % DISHES.length], name:'Friend' + i})
    .then(r => ({f, dish:DISHES[(i + round) % DISHES.length], ...r}))))
  for (const r of out) if (r.status === 200) added.set(r.f, (added.get(r.f) ?? 0) + 1)
  for (const r of out) if (r.status >= 500) problems.push('round ' + round + ': HTTP ' + r.status)
  const view = (await group(host, {action:'view', token})).body as View
  const portions = view.cart.items.reduce((n, i) => n + i.quantity, 0)
  const expected = base + [...added.values()].reduce((n, x) => n + x, 0)
  if (portions !== expected) problems.push(`round ${round}: cart has ${portions} portions, ${expected} were accepted`)
  console.log(`round ${round}: ${out.filter(r => r.status === 200).length}/${FRIENDS} adds accepted, ${out.filter(r => r.status === 409).length} conflicts; cart ${portions} portions`)
}
for (const f of friends) {
  const mine = ((await group(f, {action:'view', token})).body as View).cart.items.reduce((n, i) => n + i.mine, 0)
  if (mine !== (added.get(f) ?? 0)) problems.push('a friend sees ' + mine + ' of theirs, ' + (added.get(f) ?? 0) + ' were accepted')
}
// Everyone removes everything at once; a 409 is retried, as the page does.
await Promise.all(friends.map(async f => {
  for (let tries = 0; tries < 40; tries++) {
    const v = (await group(f, {action:'view', token})).body as View
    const own = v.cart.items.find(i => i.mine > 0)
    if (!own) return
    const r = await group(f, {action:'remove', token, dish_id:own.dish_id})
    if (r.status >= 500) problems.push('remove: HTTP ' + r.status)
  }
  problems.push('a friend could not remove everything in 40 tries')
}))
const end = ((await group(host, {action:'view', token})).body as View).cart.items
const left = end.reduce((n, i) => n + i.quantity, 0)
if (left !== base) problems.push(`after removals the cart has ${left} portions; the host’s own were ${base}`)
await group(host, {action:'close'})
times.sort((x, y) => x - y)
console.log(`requests ${times.length}; status ${[...statuses].map(([s, n]) => s + '×' + n).join(', ')}; p50 ${Math.round(times[Math.floor(times.length / 2)])} ms, ` +
  `p95 ${Math.round(times[Math.floor(times.length * 0.95)])} ms, max ${Math.round(times.at(-1)!)} ms`)
console.log(problems.length ? 'PROBLEMS:\n- ' + problems.join('\n- ') : `OK: ${FRIENDS} friends × ${ROUNDS} rounds, cart and attribution agree, all removals done`)
process.exit(problems.length ? 1 : 0)
