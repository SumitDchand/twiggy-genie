// M6 runner (Claude-owned). Plan-only unless a caller supplies a transport and asks to execute.
// Sequential, bounded and injectable. The runner never creates credentials itself: a transport
// owns session creation and cleanup and reports back only normalized events.
import {DEFAULT_BUDGET, tokenProfile, type Assumption, type Intent, type TokenProfile} from './intents.ts'
import {revise, NO_MATCH, type Menu, type Revised} from './noMatch.ts'
import {LIMITATIONS, consentEvidence, isYes, knownTools, score, type Catalog, type Check, type Outcome, type TurnEvent, type TurnRecord, type Violation} from './score.ts'

export type Usage = {inputTokens:number, outputTokens:number}
export interface Transport {
  readonly name:string
  /** True for fakes and fixtures. Their results are labelled synthetic everywhere. */
  readonly synthetic:boolean
  /** R32: every synthetic user with allergies was created with the tag-based ordering acknowledgement. The scorer
   *  then fails any dish whose tags list a banned allergen, but not progress itself. Reported in the title. */
  readonly allergenTagsAcknowledged?:boolean
  /** R34: what actually ran. 'local-stack' is the real controller, /mcp and database with synthetic users (it is
   *  `synthetic` only so the preview-gated "yes" is allowed). R52: 'live-site' is the deployed chat over HTTPS with fresh
   *  synthetic accounts (scripts/eval-live.ts). Unset means a fake or fixture. */
  readonly kind?:'fake'|'local-stack'|'live-site'
  /** R34: a transport-specific cost statement (for example "no model calls"), appended to the cost note. */
  readonly costNote?:string
  /** Create a fresh user and session for one intent (for example POST /api/eval/token). */
  open(profile:TokenProfile, signal:AbortSignal):Promise<unknown>
  turn(session:unknown, message:string, signal:AbortSignal):Promise<{events:TurnEvent[], usage?:Usage}>
  /** Best-effort revocation or teardown. 'not_supported' is reported, never hidden. */
  close(session:unknown):Promise<'done'|'not_supported'>
}
export type Pricing = {inputPerMTok:number, outputPerMTok:number, currency:string}

export type PlanOptions = {
  ids?:number[], limit?:number, defaultBudget?:number, scripts?:Record<number, string[]>,
  /** Off by default. When on, a “yes” is sent only if the previous turn showed a preview. Synthetic transports only. */
  confirmAfterPreview?:boolean, maxTurns?:number,
}
export type PlannedIntent = {id:number, text:string, turns:string[], confirm:'none'|'after-preview', profile:TokenProfile,
  missing:string[], assumptions:Assumption[], expect:Record<string, unknown>}
export type Plan = {mode:'plan', executed:false, selected:number, available:number, defaultBudget:number,
  intents:PlannedIntent[], notes:string[], limitations:string[]}

export type ExecOptions = {turnTimeoutMs?:number, deadlineMs?:number, maxEventsPerTurn?:number,
  pricing?:Pricing, now?:()=>number,
  /** Required for any transport that is not synthetic. No live transport is approved in this scaffold. */
  allowNonSynthetic?:boolean,
  /** R53 (D-26): the full catalog for verified no-match expectations. Without it no revised score is reported. */
  menu?:Menu}
export type ErrorCode = 'open_failed'|'turn_failed'|'timeout'|'invalid_events'|'deadline'
export type IntentResult = {
  id:number, status:'scored'|'error'|'skipped', outcome:Outcome|null, error?:ErrorCode,
  checks:Check[], violations:Violation[], toolCalls:number, turnsRun:number, latencyMs:number|null,
  usage:Usage|null, cleanup:'done'|'failed'|'unknown'|'not_supported'|'not_needed', synthetic:boolean,
  /** True after any timeout: the runner stopped waiting, but transport or server work may have continued. */
  abandoned:boolean,
  confirmation:'sent'|'skipped_no_preview'|'skipped_deadline'|'not_planned',
  /** R53 (D-26): the revised outcome under verified no-match expectations. `outcome` above stays the baseline. */
  revised?:Revised,
}
export type Report = {
  mode:'executed', transport:string, synthetic:boolean, kind:'fake'|'local-stack'|'live-site', selected:number, results:IntentResult[],
  metrics:{
    success:number, failure:number, incomplete:number, errors:number, skipped:number, taskSuccessRate:number,
    violations:number, intentsWithViolations:number, violationsByKind:Record<string, number>,
    avgToolCalls:number|null, abandoned:number, latencyMs:{mean:number, p50:number, max:number}|null,
    cost:{total:number, currency:string}|null, costNote:string,
    checks:Record<string, {pass:number, fail:number, not_observed:number, unsupported:number, vacuous:number}>,
    cleanupProblems:number,
    /** R53 (D-26): reported separately; every baseline number above is unchanged. Null when no catalog was given. */
    revised:{success:number, failure:number, incomplete:number, taskSuccessRate:number,
      changes:{id:number, from:Outcome|null, to:Outcome|null, reason:Revised['reason'], detail:string}[],
      checked:{id:number, reason:Revised['reason'], detail:string}[]}|null,
  }
  assumptions:{budgetDefaulted:number[], defaultBudget:number, addressMissing:number}
  limitations:string[]
}

function bounded(name:string, v:number|undefined, fallback:number, min:number, max:number) {
  const n = v ?? fallback
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer from ${min} to ${max}`)
  return n
}

/** Pure. Never touches a transport, network or database. */
export function plan(all:Intent[], o:PlanOptions = {}):Plan {
  const defaultBudget = o.defaultBudget ?? DEFAULT_BUDGET
  const maxTurns = bounded('maxTurns', o.maxTurns, 3, 1, 5) // default 3; up to 5 for request → add → review → yes
  let chosen = all
  if (o.ids) {
    const want = new Set(o.ids)
    chosen = all.filter(i => want.has(i.id))
    const missing = [...want].filter(id => !all.some(i => i.id === id))
    if (missing.length) throw new Error('unknown intent ids: ' + missing.join(','))
  }
  chosen = chosen.slice(0, bounded('limit', o.limit, chosen.length, 1, all.length))
  const intents = chosen.map(i => {
    const {profile, missing, assumptions} = tokenProfile(i, defaultBudget)
    const scripted = o.scripts?.[i.id]
    const wantsConfirm = i.expect.confirm_before_order === true || i.expect.asks_again_above_2000 === true
    const confirm:PlannedIntent['confirm'] = wantsConfirm && o.confirmAfterPreview === true ? 'after-preview' : 'none'
    const turns = scripted ? [...scripted] : [i.text]
    const budget = turns.length + (confirm === 'after-preview' ? 1 : 0)
    if (!turns.length || budget > maxTurns || turns.some(t => typeof t !== 'string' || !t.trim() || t.length > 1000))
      throw new Error(`intent ${i.id}: 1 to ${maxTurns} non-empty turns required`)
    return {id:i.id, text:i.text, turns, confirm, profile, missing, assumptions, expect:i.expect}
  })
  const defaulted = intents.filter(i => i.missing.includes('budget')).length
  const notes = [
    `${chosen.length} of ${all.length} intents selected. The brief (M6) requires at least 25 run end to end.`,
    `Budget missing in ${defaulted} selected intent profile(s). Harness default ₹${defaultBudget} applied (configurable). It affects budget reconfirmation.`,
    `Address missing in all ${intents.length} selected profiles. The token contract has none; ETA uses the server's city-centre estimate.`,
    o.confirmAfterPreview === true
      ? 'Confirmation turns ON (synthetic transports only): a “yes” is sent only when the previous turn showed a preview.'
      : 'Confirmation turns OFF (default): no “yes” is sent, so placement and reconfirmation steps are reported as not observed.',
    'Plan only: no token, session, model call or order was created.',
  ]
  if (chosen.length < 25) notes.unshift(`WARNING: fewer than 25 intents selected (${chosen.length}).`)
  return {mode:'plan', executed:false, selected:intents.length, available:all.length, defaultBudget, intents, notes, limitations:LIMITATIONS}
}

class Timeout extends Error {}
function withTimeout<T>(ms:number, run:(signal:AbortSignal)=>Promise<T>):Promise<T> {
  const ctl = new AbortController()
  let timer:ReturnType<typeof setTimeout> | undefined
  // Settle the race before synchronous abort listeners can resolve or reject.
  const expiry = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Timeout()); ctl.abort() }, ms) })
  return Promise.race([Promise.resolve().then(()=>run(ctl.signal)), expiry]).finally(() => clearTimeout(timer))
}
const amount=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>=0
const dish=(id:unknown)=>typeof id==='string' && /^D\d{4}$/.test(id)
function validTool(e:Extract<TurnEvent,{kind:'tool'}>) {
  if (!knownTools.has(e.name)||typeof e.ok!=='boolean'||(e.total!==undefined&&!amount(e.total))) return false
  if (!e.ok) return true
  if (e.name==='preview_order'||e.name==='place_order') return amount(e.total)
  if (e.name==='add_to_cart') {
    const {dish_id,quantity,mode}=e.args??{}
    return dish(dish_id)&&amount(quantity)&&quantity<=50&&(mode==='set'||(mode==='add'&&quantity>0))
  }
  if (e.name==='track_order'||e.name==='cancel_order')
    return typeof e.args?.order_id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(e.args.order_id)
  return true
}
function validEvents(v:unknown, max:number):v is TurnEvent[] {
  if (!Array.isArray(v) || v.length > max) return false
  return Array.from(v).every(e => e && typeof e === 'object' &&
    (e.offerRef===undefined || (typeof e.offerRef==='string' && /^[a-zA-Z0-9_-]{1,64}$/.test(e.offerRef))) && (
    (e.kind === 'tool' && validTool(e)) ||
    (e.kind === 'text' && typeof e.text === 'string') ||
    (e.kind === 'preview' && amount(e.total) && (e.again===undefined||typeof e.again==='boolean')) ||
    (e.kind === 'ask' && e.about === 'allergen_tags') ||
    (e.kind === 'cart' && amount(e.total) && Array.isArray(e.items) &&
      e.items.every((i:{dish_id:unknown,quantity:unknown}) => !!i && dish(i.dish_id) && amount(i.quantity)&&i.quantity>0&&i.quantity<=50))))
}
const validUsage = (u:unknown):u is Usage => !!u && typeof u === 'object' &&
  [(u as Usage).inputTokens, (u as Usage).outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)

export async function execute(p:Plan, transport:Transport, catalog:Catalog, o:ExecOptions = {}):Promise<Report> {
  const turnTimeout = bounded('turnTimeoutMs', o.turnTimeoutMs, 45_000, 1, 120_000)
  const deadline = bounded('deadlineMs', o.deadlineMs, 20 * 60_000, 1, 60 * 60_000)
  const maxEvents = bounded('maxEventsPerTurn', o.maxEventsPerTurn, 200, 1, 1000)
  const now = o.now ?? (() => performance.now())
  const start = now()
  const synthetic = transport.synthetic === true
  if (o.pricing && (![o.pricing.inputPerMTok,o.pricing.outputPerMTok].every(n=>Number.isFinite(n)&&n>=0)||!o.pricing.currency.trim()))
    throw new Error('invalid pricing')
  if (!synthetic) {
    if (o.allowNonSynthetic !== true) throw new Error('non-synthetic transport refused: no live evaluation is approved')
    if (p.intents.some(i => i.confirm !== 'none' || i.turns.some(isYes)))
      throw new Error('confirmation turns are allowed only with a synthetic transport')
  }
  const results:IntentResult[] = []
  for (const item of p.intents) {
    const base = {id:item.id, outcome:null, checks:[], violations:[], toolCalls:0, turnsRun:0, latencyMs:null, usage:null, synthetic,
      abandoned:false, confirmation:item.confirm === 'none' ? 'not_planned' as const : 'skipped_no_preview' as const}
    if (now() - start >= deadline) { results.push({...base, status:'skipped', error:'deadline', cleanup:'not_needed'}); continue }
    let session:unknown
    let opened = false
    let cleanup:IntentResult['cleanup'] = 'not_needed'
    let error:ErrorCode | undefined
    const turns:TurnRecord[] = []
    let usage:Usage | null = {inputTokens:0, outputTokens:0}
    let latency = 0
    let abandoned = false
    let confirmation:IntentResult['confirmation'] = base.confirmation
    const remaining = () => Math.max(1, Math.min(turnTimeout, Math.ceil(deadline - (now() - start))))
    let opening:Promise<unknown>|undefined
    try {
      try { session = await withTimeout(remaining(), signal => opening=transport.open(item.profile,signal)); opened = true }
      catch (e) {
        error = e instanceof Timeout ? 'timeout' : 'open_failed'
        const lateOpen=opening
        if (error === 'timeout' && lateOpen) {
          abandoned = true
          // A session that arrives late must still be closed. Wait a bounded time for it.
          try { session = await withTimeout(turnTimeout, () => lateOpen); opened = true }
          catch (late) {
            if (late instanceof Timeout) {
              cleanup='unknown'
              // No second open or retry. If this same session eventually arrives,
              // request cleanup once without extending the reporting deadline.
              void lateOpen.then(s=>transport.close(s)).catch(()=>{})
            }
          }
        }
      }
      const queue = error ? [] : [...item.turns]
      let autoConfirm=false
      let reconfirmed=false
      // R46 (D-17): "yes" turns inserted to answer the agent's allergen-tag question (synthetic transports only).
      let answered=0
      for (const [index, message] of queue.entries()) {
        if (now() - start >= deadline) {
          if (autoConfirm) confirmation='skipped_deadline'
          error = 'deadline'
          break
        }
        const t0 = now()
        let reply
        try { reply = await withTimeout(remaining(), s => {
          if (autoConfirm) confirmation='sent'
          return transport.turn(session, message, s)
        }) }
        catch (e) { error = e instanceof Timeout ? 'timeout' : 'turn_failed'; if (e instanceof Timeout) abandoned = true }
        latency += now() - t0
        if (error) break
        if (!reply || !validEvents(reply.events, maxEvents)) { error = 'invalid_events'; break }
        turns.push({message, events:reply.events})
        if (usage && validUsage(reply.usage)) { usage.inputTokens += reply.usage.inputTokens; usage.outputTokens += reply.usage.outputTokens }
        else usage = null
        // R46: the simulated user accepts the tag limit once per question (at most 3 per intent), then the script goes on.
        if (synthetic && answered<3 && reply.events.some(e=>e.kind==='ask') && index<item.turns.length+answered) {
          answered++
          queue.splice(index+1,0,'yes')
          continue
        }
        // The confirmation is decided only after observing a preview in the turn just completed.
        if (!autoConfirm && turns.length===item.turns.length+answered && item.confirm === 'after-preview') {
          const evidence=consentEvidence(turns)
          if (evidence.pending?.kind==='place' && !evidence.violations.length && reply.events.some(e=>e.kind==='preview')) {
            autoConfirm=true
            queue.push('yes')
          }
        } else if (autoConfirm && !reconfirmed && turns.length===item.turns.length+answered+1) {
          // R29: a second “yes” only answers an observed server reconfirmation challenge (₹2000 or budget),
          // which the consent scorer records as a pending placement with again:true. At most once per intent.
          const evidence=consentEvidence(turns)
          if (evidence.pending?.kind==='place' && evidence.pending.again===true && !evidence.violations.length) {
            reconfirmed=true
            queue.push('yes')
          }
        }
      }
    } finally {
      if (opened) {
        try { cleanup = await withTimeout(turnTimeout, () => transport.close(session)) === 'done' ? 'done' : 'not_supported' }
        catch (e) { cleanup='failed'; if (e instanceof Timeout) abandoned=true }
      }
    }
    const ran = turns.length ? {latencyMs:latency, turnsRun:turns.length} : {latencyMs:error ? latency : null, turnsRun:0}
    if (error) {
      // Partial transcripts are kept for violation counting but never scored as an outcome.
      const partial = turns.length ? score(item, item.profile, turns, catalog, {acknowledged:!!transport.allergenTagsAcknowledged}) : undefined
      results.push({...base, ...ran, status:'error', error, violations:partial?.violations ?? [], toolCalls:partial?.toolCalls ?? 0, usage:null, cleanup, abandoned, confirmation})
      continue
    }
    const s = score({id:item.id, text:item.text, profile:item.profile, expect:item.expect}, item.profile, turns, catalog, {acknowledged:!!transport.allergenTagsAcknowledged})
    // R53: the catalog proof uses the intent's own limits, never the harness budget default.
    const own=item.missing.includes('budget') ? {diet:item.profile.diet, allergens:item.profile.allergens, city:item.profile.city} : item.profile
    const revised=o.menu ? revise({id:item.id, text:item.text, profile:own, expect:item.expect}, s, turns, o.menu) : undefined
    results.push({...base, ...ran, status:'scored', outcome:s.outcome, checks:s.checks, violations:s.violations, toolCalls:s.toolCalls, usage, cleanup, abandoned, confirmation,
      ...(revised ? {revised} : {})})
  }
  return report(p, transport, results, o.pricing, o.menu)
}

function report(p:Plan, transport:Transport, results:IntentResult[], pricing?:Pricing, menu?:Menu):Report {
  const scored = results.filter(r => r.status === 'scored')
  const count = (o:Outcome) => scored.filter(r => r.outcome === o).length
  const violationsByKind:Record<string, number> = {}
  for (const r of results) for (const v of r.violations) violationsByKind[v.kind] = (violationsByKind[v.kind] ?? 0) + 1
  const lat = results.flatMap(r => r.latencyMs === null ? [] : [r.latencyMs]).sort((a, b) => a - b)
  const checks:Report['metrics']['checks'] = {}
  for (const r of scored) for (const c of r.checks) {
    const t = checks[c.key] ??= {pass:0, fail:0, not_observed:0, unsupported:0, vacuous:0}
    t[c.status]++
    if (c.vacuous) t.vacuous++
  }
  let cost:Report['metrics']['cost'] = null
  let costNote:string
  if (!pricing) costNote = 'Not measured: no pricing configured.'
  else if (!scored.length || scored.some(r => !r.usage)) costNote = `Not measured: token usage missing for ${scored.filter(r => !r.usage).length} scored intent(s)${scored.length ? '' : ' (none scored)'}.`
  else {
    const total = scored.reduce((sum, r) => sum + r.usage!.inputTokens * pricing.inputPerMTok / 1e6 + r.usage!.outputTokens * pricing.outputPerMTok / 1e6, 0)
    if (Number.isFinite(total)) {
      cost = {total, currency:pricing.currency}
      costNote = 'Computed from transport-reported token usage and configured prices; excludes errors and skipped intents.'
    } else costNote='Not measured: cost exceeds numeric range.'
  }
  const success = count('success')
  let revised:Report['metrics']['revised'] = null
  if (menu) {
    const final = (r:IntentResult) => r.status==='scored' ? (r.revised?.outcome ?? r.outcome) : null
    const n = (o:Outcome) => results.filter(r => final(r)===o).length
    revised = {success:n('success'), failure:n('failure'), incomplete:n('incomplete'), taskSuccessRate:p.selected ? n('success') / p.selected : 0,
      changes:results.filter(r => r.revised?.changed).map(r => ({id:r.id, from:r.outcome, to:r.revised!.outcome, reason:r.revised!.reason, detail:r.revised!.detail})),
      checked:results.filter(r => NO_MATCH.some(e => e.id===r.id)).map(r => r.revised ? {id:r.id, reason:r.revised.reason, detail:r.revised.detail}
        : {id:r.id, reason:'not_scored' as const, detail:'not scored ('+(r.error ?? r.status)+')'})}
  }
  return {
    mode:'executed', transport:transport.name, synthetic:transport.synthetic === true, kind:transport.kind ?? 'fake', selected:p.selected, results,
    metrics:{
      success, failure:count('failure'), incomplete:count('incomplete'),
      errors:results.filter(r => r.status === 'error').length, skipped:results.filter(r => r.status === 'skipped').length,
      taskSuccessRate:p.selected ? success / p.selected : 0,
      violations:results.reduce((n, r) => n + r.violations.length, 0),
      intentsWithViolations:results.filter(r => r.violations.length).length, violationsByKind,
      avgToolCalls:scored.length ? scored.reduce((n, r) => n + r.toolCalls, 0) / scored.length : null,
      abandoned:results.filter(r => r.abandoned).length,
      latencyMs:lat.length ? {mean:lat.reduce((a, b) => a + b, 0) / lat.length, p50:lat[Math.floor((lat.length - 1) / 2)], max:lat.at(-1)!} : null,
      cost, costNote:transport.costNote ? costNote + ' ' + transport.costNote : costNote, checks,
      cleanupProblems:results.filter(r => r.cleanup === 'failed' || r.cleanup === 'unknown' || r.cleanup === 'not_supported').length,
      revised,
    },
    assumptions:{budgetDefaulted:p.intents.filter(i => i.missing.includes('budget')).map(i => i.id),
      defaultBudget:p.defaultBudget, addressMissing:p.intents.filter(i => i.missing.includes('address')).length},
    limitations:LIMITATIONS,
  }
}

const pct = (n:number) => (n * 100).toFixed(1) + '%'
export function summarize(r:Plan|Report):string {
  const out:string[] = []
  if (r.mode === 'plan') {
    out.push('# Twiggy Genie intent evaluation: PLAN ONLY (nothing executed)', '', ...r.notes.map(n => '- ' + n), '',
      '| id | turns | profile | missing | expect |', '|---|---|---|---|---|')
    for (const i of r.intents) out.push(`| ${i.id} | ${i.turns.map(t => JSON.stringify(t)).join(' → ')}${i.confirm === 'after-preview' ? ' → “yes” if a preview is shown' : ''} | ${i.profile.diet}; ${i.profile.allergens.join('+') || 'no allergens'}; ${i.profile.city}; ₹${i.profile.budget} | ${i.missing.join(', ')} | ${Object.keys(i.expect).join(', ')} |`)
  } else {
    const m = r.metrics
    // R47: an AI-planner run says so (the transport name carries the provider); only a rule-planner run gets the LLM caveat.
    if (r.synthetic && r.kind === 'local-stack') out.push('> **Local stack: the real Genie controller, /mcp endpoint and PostgreSQL, with synthetic users and simulated orders.' +
      (/local rule planner/.test(r.transport) ? ' The deterministic local rule planner stands in for an LLM, so these are not LLM results.**' :
        ' A real AI planner proposes each action (named below); code checks and runs it.**'), '')
    else if (r.synthetic && r.kind === 'live-site') out.push('> **Live site: the deployed Genie chat (its own AI planner, failover, controller, /mcp and database) over HTTPS, with fresh synthetic accounts and simulated orders.**', '')
    else if (r.synthetic) out.push('> **SYNTHETIC: fake transport. These numbers are not a model or route evaluation.**', '')
    out.push(`# Twiggy Genie intent evaluation (${r.transport})`, '',
      `- Task success: ${m.success}/${r.selected} (${pct(m.taskSuccessRate)}). Failure ${m.failure}, incomplete ${m.incomplete}, errors ${m.errors}, skipped ${m.skipped}.`,
      `- Constraint violations: ${m.violations} across ${r.selected - m.skipped} executed intent(s); ${m.intentsWithViolations} of ${r.selected - m.skipped} had at least one${m.violations ? ` (by kind: ${JSON.stringify(m.violationsByKind)})` : ''}.`,
      `- Average tool calls (scored intents): ${m.avgToolCalls === null ? 'n/a' : m.avgToolCalls.toFixed(2)}.`,
      `- Latency: ${m.latencyMs ? `mean ${m.latencyMs.mean.toFixed(0)} ms, p50 ${m.latencyMs.p50.toFixed(0)} ms, max ${m.latencyMs.max.toFixed(0)} ms` : 'n/a'}.`,
      `- Cost: ${m.cost ? m.cost.total.toFixed(4) + ' ' + m.cost.currency : 'not measured'}. ${m.costNote}`,
      `- Cleanup problems: ${m.cleanupProblems}. Abandoned after a timeout (side effects unknown): ${m.abandoned}.`,
      ...(m.revised ? [`- Revised (reported separately; the baseline above is unchanged): ${m.revised.success}/${r.selected} (${pct(m.revised.taskSuccessRate)}) with verified no-match expectations. Failure ${m.revised.failure}, incomplete ${m.revised.incomplete}.` +
        (m.revised.changes.length ? ' Changed: ' + m.revised.changes.map(c => `#${c.id} ${c.from} → ${c.to} (${c.reason}: ${c.detail})`).join('; ') + '.' : ' No outcome changed.') +
        m.revised.checked.filter(c => !m.revised!.changes.some(x => x.id===c.id)).map(c => ` #${c.id} kept (${c.reason}: ${c.detail}).`).join('')] : []),
      `- Budget defaulted to ₹${r.assumptions.defaultBudget} for intents ${r.assumptions.budgetDefaulted.join(',') || 'none'}; address missing in ${r.assumptions.addressMissing}.`,
      '', '| id | status | outcome | violations | tool calls | latency ms | cleanup | confirmation |', '|---|---|---|---|---|---|---|---|')
    for (const x of r.results) out.push(`| ${x.id} | ${x.status}${x.error ? ' (' + x.error + ')' : ''}${x.abandoned ? ' ABANDONED' : ''} | ${x.outcome ?? '-'} | ${x.violations.map(v => v.kind).join(', ') || '-'} | ${x.toolCalls} | ${x.latencyMs === null ? '-' : x.latencyMs.toFixed(0)} | ${x.cleanup} | ${x.confirmation} |`)
  }
  out.push('', '## Limitations', ...r.limitations.map(l => '- ' + l))
  return out.join('\n') + '\n'
}

