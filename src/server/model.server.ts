// Server-only Genie model bootstrap (R29). Off unless the deployment explicitly sets GENIE_MODEL_PROVIDER.
// Reads only the names below, once, at server start; never from a request, browser or model. Never logs
// values. A 'configured' result means the adapter object was constructed locally: nothing is sent until a chat
// turn needs a model decision. Checkout has its own gate (src/agent/mcp.ts) that this does not touch.
//
//   GENIE_MODEL_PROVIDER  "gemini", "groq" (src/agent/provider.server.ts) or "local"
//                         (src/agent/planner.ts: a deterministic rule-based planner, not an AI model; no key,
//                         no network). Empty or unset = disabled.
//   GENIE_MODEL           explicit model identifier for that provider (gemini-* or a Groq model id)
//   GENIE_MODEL_TIMEOUT_MS optional integer: 1–15000 for gemini, 1–30000 for groq
//   GEMINI_API_KEY / GROQ_API_KEY  server secret for the chosen provider; only that one is read
//   R35 (all optional):
//   GENIE_WRITER_MODEL    groq only: a model id for layer 3, which phrases chat replies about search and
//                         suggestion results from verified facts (code checks every reply). Unset = template replies.
//   GENIE_FALLBACK        "off" disables the rule-based fallback planner used when the AI planner fails or times out.
//   GENIE_AI_CHIPS        R44: on by default for groq: after each reply the AI writes the next-step chips and
//                         predicts the next message, with less context as quota runs low and code chips when it is
//                         nearly gone (src/agent/suggest.ts). "off" = code picks chips. (Gemini: always code.)
//   GENIE_SUGGEST_MODEL   R44, optional: a different (smaller, faster) model id for the chip writer. Unset = GENIE_MODEL.
//   R47 (D-18, optional, groq only):
//   GENIE_FAILOVER_PROVIDER "gemini": when Groq is busy (rate limit, timeout, provider error) the same message goes to
//                         Gemini and Groq rests for GENIE_FAILOVER_COOLDOWN_MS (default 60000); while it rests the
//                         writer and AI chips also skip Groq. The rule planner still answers when both fail.
//   GENIE_FAILOVER_MODEL  the Gemini model id (gemini-*); GEMINI_API_KEY is then read as well.
//   GENIE_FAILOVER_TIMEOUT_MS optional 1–15000 (default 8000).
//   A missing key or invalid failover value leaves failover off; Groq and the rule planner work as before.
import {configureProvider, type ProviderResult} from '../agent/provider.server.ts'
import {createLocalPlanner} from '../agent/planner.ts'
import {createOpenAICompatibleSuggester, createOpenAICompatibleWriter, OPENAI_COMPATIBLE, type CompatibleProvider} from '../agent/openai.server.ts'
import {createFailoverModel} from '../agent/failover.ts'
import type {GenieModel} from '../agent/contract.ts'

export type ModelEnv = Readonly<Record<string, string | undefined>>

export function modelFromEnv(env:ModelEnv, send:typeof globalThis.fetch):ProviderResult {
  const provider = env.GENIE_MODEL_PROVIDER?.trim()
  if (!provider) return {status:'disabled', model:null}
  if (provider === 'local') return {status:'configured', model:createLocalPlanner()}
  const settings:Record<string, unknown> = {enabled:true, provider, model:env.GENIE_MODEL?.trim() ?? ''}
  const timeout = env.GENIE_MODEL_TIMEOUT_MS?.trim()
  // A malformed timeout is passed through as NaN so configureProvider reports it invalid (fail closed).
  if (timeout) settings.timeoutMs = /^\d{1,5}$/.test(timeout) ? Number(timeout) : Number.NaN
  let key:string|undefined
  const result = configureProvider(settings, chosen => {
    const apiKey = chosen === 'groq' ? env.GROQ_API_KEY : env.GEMINI_API_KEY
    if (!apiKey) throw Error()
    key = apiKey
    return {apiKey, fetch:send}
  })
  if (result.status !== 'configured' || !key) return result
  let model = result.model
  let cooling = () => false
  const second = provider === 'groq' ? failoverFrom(env, send) : null
  if (second) {
    try {
      const raw = env.GENIE_FAILOVER_COOLDOWN_MS?.trim()
      const both = createFailoverModel(model, second, raw ? {cooldownMs:/^\d{1,6}$/.test(raw) ? Number(raw) : Number.NaN} : {})
      model = both
      cooling = both.cooling
    } catch { /* an invalid cooldown leaves failover off */ }
  }
  if (env.GENIE_FALLBACK?.trim() !== 'off') model.fallback = createLocalPlanner()
  if (env.GENIE_AI_CHIPS?.trim() !== 'off' && provider !== 'gemini' && Object.hasOwn(OPENAI_COMPATIBLE, provider)) {
    try {
      const chips = createOpenAICompatibleSuggester({provider:provider as CompatibleProvider,
        model:env.GENIE_SUGGEST_MODEL?.trim() || (env.GENIE_MODEL?.trim() ?? ''), apiKey:key, fetch:send})
      // While Groq rests (failover), code picks the chips.
      model.suggester = {tier:() => cooling() ? 'off' : chips.tier(), suggest:(input, signal) => chips.suggest(input, signal)}
    } catch { /* an invalid chip model leaves chips to code; the chat itself is unaffected */ }
  }
  const writer = env.GENIE_WRITER_MODEL?.trim()
  if (writer) {
    if (provider === 'gemini' || !Object.hasOwn(OPENAI_COMPATIBLE, provider)) return {status:'invalid', model:null}
    try {
      const phrasing = createOpenAICompatibleWriter({provider:provider as CompatibleProvider, model:writer, apiKey:key, fetch:send})
      // While Groq rests (failover), the template reply is used at once instead of waiting on a busy provider.
      model.writer = {write:(input, signal) => cooling() ? Promise.reject(Error('resting')) : phrasing.write(input, signal)}
    } catch { return {status:'invalid', model:null} }
  }
  return {status:'configured', model}
}

/** The optional second planner (R47). Any missing or invalid value returns null: failover stays off. */
function failoverFrom(env:ModelEnv, send:typeof globalThis.fetch):GenieModel | null {
  if (env.GENIE_FAILOVER_PROVIDER?.trim() !== 'gemini') return null
  const settings:Record<string, unknown> = {enabled:true, provider:'gemini', model:env.GENIE_FAILOVER_MODEL?.trim() ?? ''}
  const timeout = env.GENIE_FAILOVER_TIMEOUT_MS?.trim()
  if (timeout) settings.timeoutMs = /^\d{1,5}$/.test(timeout) ? Number(timeout) : Number.NaN
  const result = configureProvider(settings, () => {
    const apiKey = env.GEMINI_API_KEY
    if (!apiKey) throw Error()
    return {apiKey, fetch:send}
  })
  return result.status === 'configured' ? result.model : null
}
