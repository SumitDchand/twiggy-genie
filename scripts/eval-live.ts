// R52 M6 on the deployed site: the 40 organiser intents through the live Genie chat, the way a judge would use it.
//   node scripts/eval-live.ts [--site https://twiggy-genie-five-ruddy.vercel.app] [--ids 1,2 | --limit N]
//     [--gap-ms 12000] [--ack-allergen-tags] [--json] [--out transcripts.json]
// Each intent signs up a fresh synthetic account on /account's API (/api/auth) with the intent's profile, then chats
// through /api/chat over HTTPS. Everything after that is the deployed app's own: its AI planner and failover chain,
// the controller, /mcp and the database. The same runner and scorer as scripts/eval-stack.ts judge the transcript.
// The stream has no tool arguments, so the transport rebuilds tool events from what the server itself streams:
//   - trace events give each tool call's name and result (ok or refused);
//   - cart events give the dishes and quantities in the cart (the scorer's allergen and diet checks read them);
//   - preview events give the totals; a refused place_order followed by a "confirm again" preview is the server's
//     RECONFIRMATION_REQUIRED; "Order … placed for ₹X" gives the placed total;
//   - while an approval is pending the suggested replies are exactly Yes and No: with no preview and no
//     "Cancel order" text in that turn, it is the once-per-chat allergen-tag question.
// Synthetic accounts and simulated orders only (nothing is cooked, delivered or charged). The accounts stay in the
// site's database, named eval_<run>_<intent>; passwords are random, kept in memory and never printed. Token use is
// the server's, invisible here: measure it with the provider's rate-limit headers before and after the run.
// Only this project's own deployment or a loopback build is allowed.
import {randomBytes} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {parseArgs} from 'node:util'
import {loadIntents, type TokenProfile} from '../src/eval/intents.ts'
import {loadCatalog} from '../src/eval/score.ts'
import {loadMenu} from '../src/eval/noMatch.ts'
import {mapStream, type StreamEvent} from '../src/eval/liveStream.ts'
import {execute, plan, summarize, type Transport} from '../src/eval/runner.ts'

const OWN_SITE = 'https://twiggy-genie-five-ruddy.vercel.app'
const a = parseArgs({args:process.argv.slice(2), options:{site:{type:'string'}, ids:{type:'string'}, limit:{type:'string'},
  'gap-ms':{type:'string'}, 'ack-allergen-tags':{type:'boolean'}, json:{type:'boolean'}, out:{type:'string'}}}).values
const site = new URL(a.site ?? OWN_SITE).origin
if (site !== OWN_SITE && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(site)) { console.error('Only ' + OWN_SITE + ' or a loopback build.'); process.exit(2) }
const gapMs = Number(a['gap-ms'] ?? 12000)
const run = randomBytes(3).toString('hex')

type Session = {cookie:string, cursor:string, cart:Map<string, number>, label:string, log:{message:string, status:number, reply:string}[]}

async function chat(s:Session, message:string, signal:AbortSignal):Promise<StreamEvent[]> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(site + '/api/chat', {method:'POST', signal, headers:{origin:site, cookie:s.cookie,
      'content-type':'application/x-www-form-urlencoded'}, body:new URLSearchParams({message, cursor:s.cursor})})
    if (r.status === 409 && attempt < 3) { await r.body?.cancel(); await sleep(2000, undefined, {signal}); continue }
    const text = r.status === 200 ? await r.text() : ''
    if (r.status !== 200) { await r.body?.cancel().catch(() => {}); s.log.push({message, status:r.status, reply:''}); throw Error('chat ' + r.status) }
    const events = text.split('\n').filter(Boolean).map(l => JSON.parse(l) as StreamEvent)
    const done = events.find(e => e.type === 'done')
    s.log.push({message, status:r.status, reply:events.filter(e => e.type === 'text').map(e => String(e.text) + (e.note ? ' ' + String(e.note) : '')).join(' ').slice(0, 600)})
    if (!done || typeof done.cursor !== 'string') throw Error('no done event')
    s.cursor = done.cursor
    return events
  }
}

let opened = 0, lastOpen = 0
const sessions:Session[] = []
const transport:Transport = {
  name:'live site ' + site + ' (deployed Genie: its own AI planner, failover and controller)' + (a['ack-allergen-tags'] ? ' · allergy users acknowledged tag-based ordering' : ''),
  synthetic:true, // synthetic accounts and simulated orders: lets the runner send the preview-gated "yes"
  kind:'live-site',
  costNote:'Live site: the planner runs on the server, so tokens are not visible to this client. Groq and Gemini free tiers (nothing billed); request counts come from the provider\'s rate-limit headers before and after the run.',
  allergenTagsAcknowledged:!!a['ack-allergen-tags'],
  async open(profile:TokenProfile, signal) {
    const wait = lastOpen + gapMs - Date.now()
    if (opened && wait > 0) await sleep(wait, undefined, {signal})
    lastOpen = Date.now()
    const label = String(++opened).padStart(2, '0')
    const form = new URLSearchParams({action:'signup', username:'eval_' + run + '_' + label, password:randomBytes(18).toString('base64url'),
      address:'Synthetic eval address, ' + profile.city, city:profile.city, diet:profile.diet, budget:String(profile.budget),
      allergens:profile.allergens.join(','), ...(a['ack-allergen-tags'] && profile.allergens.length ? {allergenAck:'yes'} : {})})
    let r:Response | undefined
    for (let i = 0; i < 4; i++) {
      r = await fetch(site + '/api/auth', {method:'POST', signal, headers:{origin:site, 'content-type':'application/x-www-form-urlencoded'}, body:form})
      if (r.status !== 429) break
      await r.body?.cancel(); await sleep(5000, undefined, {signal})
    }
    if (!r || r.status !== 201) throw Error('signup ' + r?.status)
    await r.body?.cancel().catch(() => {})
    const set = r.headers.getSetCookie().map(c => c.split(';')[0]).find(c => /^(__Host-twiggy|twiggy-local)=/.test(c))
    if (!set) throw Error('no session cookie')
    const s:Session = {cookie:set, cursor:'', cart:new Map(), label, log:[]}
    sessions.push(s)
    const sync = await chat(s, '', signal) // the read-only sync the page makes on load: issues the first cursor
    mapStream(sync, s.cart)
    return s
  },
  async turn(session, message, signal) {
    const s = session as Session
    return {events:mapStream(await chat(s, message, signal), s.cart)}
  },
  // Simulated orders finish on their own; the synthetic account stays (there is no delete endpoint).
  async close() { return 'not_supported' },
}

/** Same simulated user as scripts/eval-stack.ts: request → pick → review; the runner says "yes" only after a preview. */
function portions(text:string) {
  const n = /\bfor (two|three|four|\d{1,2})\b/.exec(text)?.[1] ?? /\b(\d{1,2})\s+\w+/.exec(text.replace(/(?:under|below|in|within)\s+\d+/g, ''))?.[1]
  const words:Record<string, number> = {two:2, three:3, four:4}
  return n ? words[n] ?? Number(n) : 1
}
function script(i:{id:number, text:string, expect:Record<string, unknown>}):string[] {
  const n = portions(i.text)
  const pick = n > 1 ? ['add the first one', String(n)] : ['add the first one']
  if (i.expect.asks_again_above_2000 === true || i.expect.confirm_before_order === true) return [i.text, ...pick, 'checkout']
  if (i.expect.asks_clarifying_question === true) return [i.text]
  return [i.text, ...pick]
}

{
  const intents = loadIntents()
  const ids = a.ids?.split(',').map(Number)
  const chosen = ids ? intents.filter(i => ids.includes(i.id)) : intents
  const p = plan(chosen, {limit:a.limit ? Number(a.limit) : undefined, confirmAfterPreview:true, maxTurns:5,
    scripts:Object.fromEntries(chosen.map(i => [i.id, script(i)]))})
  const started = new Date()
  const report = await execute(p, transport, loadCatalog(), {turnTimeoutMs:60_000, deadlineMs:60 * 60_000, menu:loadMenu()})
  if (a.out) writeFileSync(a.out, JSON.stringify({site, run, started, intents:p.intents.map((x, k) => ({id:x.id, transcript:sessions[k]?.log ?? []})), report}, null, 2), {mode:0o600})
  console.log(a.json ? JSON.stringify(report, null, 2) : summarize(report))
  console.log(`\nRun ${run}: ${opened} synthetic accounts (eval_${run}_01…), started ${started.toISOString()}.`)
}
