// Server-only Genie model bootstrap (R29). Off unless the deployment explicitly sets GENIE_MODEL_PROVIDER.
// Reads only the names below, once, at server start; never from a request, browser or model. Never logs
// values. A 'configured' result means the adapter object was constructed locally: nothing is sent until a chat
// turn needs a model decision. Checkout has its own gate (src/agent/mcp.ts) that this does not touch.
//
//   GENIE_MODEL_PROVIDER  "gemini", "xai" (Grok), "groq" (src/agent/provider.server.ts) or "local"
//                         (src/agent/planner.ts: a deterministic rule-based planner, not an AI model; no key,
//                         no network). Empty or unset = disabled.
//   GENIE_MODEL           explicit model identifier for that provider (gemini-*, grok-*, or a Groq model id)
//   GENIE_MODEL_TIMEOUT_MS optional integer: 1–15000 for gemini, 1–30000 for xai and groq
//   GEMINI_API_KEY / XAI_API_KEY / GROQ_API_KEY  server secret for the chosen provider; only that one is read
//   R35 (all optional):
//   GENIE_WRITER_MODEL    xai or groq only: a model id for layer 3, which phrases chat replies about search and
//                         suggestion results from verified facts (code checks every reply). Unset = template replies.
//   GENIE_FALLBACK        "off" disables the rule-based fallback planner used when the AI planner fails or times out.
//   GENIE_AI_CHIPS        R44: on by default for xai and groq: after each reply the AI writes the next-step chips and
//                         predicts the next message, with less context as quota runs low and code chips when it is
//                         nearly gone (src/agent/suggest.ts). "off" = code picks chips. (Gemini: always code.)
//   GENIE_SUGGEST_MODEL   R44, optional: a different (smaller, faster) model id for the chip writer. Unset = GENIE_MODEL.
import {configureProvider, type ProviderResult} from '../agent/provider.server.ts'
import {createLocalPlanner} from '../agent/planner.ts'
import {createOpenAICompatibleSuggester, createOpenAICompatibleWriter, OPENAI_COMPATIBLE, type CompatibleProvider} from '../agent/openai.server.ts'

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
    const apiKey = chosen === 'xai' ? env.XAI_API_KEY : chosen === 'groq' ? env.GROQ_API_KEY : env.GEMINI_API_KEY
    if (!apiKey) throw Error()
    key = apiKey
    return {apiKey, fetch:send}
  })
  if (result.status !== 'configured' || !key) return result
  const model = result.model
  if (env.GENIE_FALLBACK?.trim() !== 'off') model.fallback = createLocalPlanner()
  if (env.GENIE_AI_CHIPS?.trim() !== 'off' && provider !== 'gemini' && Object.hasOwn(OPENAI_COMPATIBLE, provider)) {
    try {
      model.suggester = createOpenAICompatibleSuggester({provider:provider as CompatibleProvider,
        model:env.GENIE_SUGGEST_MODEL?.trim() || (env.GENIE_MODEL?.trim() ?? ''), apiKey:key, fetch:send})
    } catch { /* an invalid chip model leaves chips to code; the chat itself is unaffected */ }
  }
  const writer = env.GENIE_WRITER_MODEL?.trim()
  if (writer) {
    if (provider === 'gemini' || !Object.hasOwn(OPENAI_COMPATIBLE, provider)) return {status:'invalid', model:null}
    try {
      model.writer = createOpenAICompatibleWriter({provider:provider as CompatibleProvider, model:writer, apiKey:key, fetch:send})
    } catch { return {status:'invalid', model:null} }
  }
  return result
}
