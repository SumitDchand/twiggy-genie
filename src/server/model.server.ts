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
import {configureProvider, type ProviderResult} from '../agent/provider.server.ts'
import {createLocalPlanner} from '../agent/planner.ts'

export type ModelEnv = Readonly<Record<string, string | undefined>>

export function modelFromEnv(env:ModelEnv, send:typeof globalThis.fetch):ProviderResult {
  const provider = env.GENIE_MODEL_PROVIDER?.trim()
  if (!provider) return {status:'disabled', model:null}
  if (provider === 'local') return {status:'configured', model:createLocalPlanner()}
  const settings:Record<string, unknown> = {enabled:true, provider, model:env.GENIE_MODEL?.trim() ?? ''}
  const timeout = env.GENIE_MODEL_TIMEOUT_MS?.trim()
  // A malformed timeout is passed through as NaN so configureProvider reports it invalid (fail closed).
  if (timeout) settings.timeoutMs = /^\d{1,5}$/.test(timeout) ? Number(timeout) : Number.NaN
  return configureProvider(settings, chosen => {
    const apiKey = chosen === 'xai' ? env.XAI_API_KEY : chosen === 'groq' ? env.GROQ_API_KEY : env.GEMINI_API_KEY
    if (!apiKey) throw Error()
    return {apiKey, fetch:send}
  })
}
