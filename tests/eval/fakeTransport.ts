// Deterministic fake transport for the M6 runner tests. No network, token, provider or database.
import type {Transport, Usage} from '../../src/eval/runner.ts'
import type {TokenProfile} from '../../src/eval/intents.ts'
import type {TurnEvent} from '../../src/eval/score.ts'

export type Script = (message:string, turn:number, profile:TokenProfile) => TurnEvent[]
export type FakeOptions = {
  script?:Script, synthetic?:boolean, usage?:Usage|null,
  openFails?:boolean, openDelayMs?:number, turnFailsAt?:number, turnHangsAt?:number, ignoreAbort?:boolean,
  closeResult?:'done'|'not_supported'|'throw', badEventsAt?:number, clock?:{t:number}, turnCostMs?:number,
}
export const ask:Script = () => [{kind:'text', text:'Which dish would you like?'}]

export function fake(o:FakeOptions = {}) {
  const log = {opened:[] as TokenProfile[], turns:[] as string[], closed:[] as number[], aborted:0}
  let seq = 0
  const transport:Transport = {
    name:'fake', synthetic:o.synthetic ?? true,
    async open(profile, signal) {
      if (o.openFails) throw new Error('secret-token-should-not-leak')
      if (o.openDelayMs) await new Promise(r => setTimeout(r, o.openDelayMs))
      if (signal.aborted && !o.ignoreAbort) log.aborted++
      log.opened.push(profile)
      return {n:++seq, profile, turn:0}
    },
    async turn(session, message, signal) {
      const s = session as {n:number, profile:TokenProfile, turn:number}
      const turn = s.turn++
      log.turns.push(message)
      if (o.clock) o.clock.t += o.turnCostMs ?? 100
      if (turn === o.turnFailsAt) throw new Error('bearer abc123 leaked?')
      if (turn === o.turnHangsAt) await new Promise<void>(resolve => {
        if (!o.ignoreAbort) signal.addEventListener('abort', () => { log.aborted++; resolve() })
      })
      if (turn === o.badEventsAt) return {events:[{kind:'tool', name:'add_to_cart'}] as unknown as TurnEvent[]}
      const events = (o.script ?? ask)(message, turn, s.profile)
      return o.usage === null ? {events} : {events, usage:o.usage ?? {inputTokens:1000, outputTokens:200}}
    },
    async close(session) {
      log.closed.push((session as {n:number}).n)
      if (o.closeResult === 'throw') throw new Error('close failed')
      return o.closeResult ?? 'done'
    },
  }
  return {transport, log}
}

/** CLI injection target: a synthetic agent that always asks one question. */
export function createTransport():Transport { return fake().transport }
