// R47 (D-18): planner failover. Groq answers first; when it is busy (rate limit, timeout, network or server error) the
// same message goes to the second provider (Gemini), and Groq rests for a cooldown so later turns skip the failing
// call instead of waiting for it. When both fail, the caller's rule planner answers (genie.ts, model.fallback).
// A reply that arrived but failed the action checks is not "busy": the second provider gets that message, with no
// cooldown. The cooldown is per server instance and lives in memory only.
import type {GenieModel} from './contract.ts'

export type FailureKind = 'busy' | 'invalid'

/** Every adapter throws this one opaque error; kind says only whether the provider answered at all. */
export function modelError(kind:FailureKind):Error {
  return Object.assign(Error('Model request unavailable'), {kind})
}
export const isBusy = (e:unknown) => typeof e === 'object' && e !== null && (e as {kind?:unknown}).kind === 'busy'

export type FailoverModel = GenieModel & {
  /** true while the primary provider rests after a busy failure. */
  cooling():boolean
}

export function createFailoverModel(primary:GenieModel, secondary:GenieModel,
  options:{cooldownMs?:number, now?:() => number} = {}):FailoverModel {
  const cooldownMs = options.cooldownMs ?? 60_000
  const now = options.now ?? Date.now
  if (!Number.isInteger(cooldownMs) || cooldownMs < 0 || cooldownMs > 600_000) throw Error('Invalid failover configuration')
  let until = 0
  return {
    conversational:true,
    cooling:() => now() < until,
    async decide(input, signal) {
      if (now() >= until) {
        try {
          return await primary.decide(structuredClone(input), signal)
        } catch (e) {
          signal.throwIfAborted()
          if (isBusy(e)) until = now() + cooldownMs
        }
      }
      return secondary.decide(structuredClone(input), signal)
    },
  }
}
