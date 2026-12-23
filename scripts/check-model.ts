// One live test call through the app's configured planner. Prints provider, model, status and the proposed
// action only; never the key, headers or raw provider output. Sends one synthetic message, places nothing.
//   node --env-file=.env.local scripts/check-model.ts
import {modelFromEnv} from '../src/server/model.server.ts'

const provider = process.env.GENIE_MODEL_PROVIDER?.trim() || '(empty: chat off)'
const keyName = {gemini:'GEMINI_API_KEY', xai:'XAI_API_KEY', groq:'GROQ_API_KEY'}[provider]
console.log('provider:', provider, '| model:', process.env.GENIE_MODEL?.trim() || '(empty)',
  keyName ? '| ' + keyName + ': ' + (process.env[keyName] ? 'set' : 'MISSING') : '')
const r = modelFromEnv(process.env, globalThis.fetch)
console.log('config:', r.status)
if (!r.model) process.exit(r.status === 'disabled' ? 0 : 1)
const t = Date.now()
try {
  const p = await r.model.decide({message:'veg biryani under 300', history:[], cart:[], choices:[]}, AbortSignal.timeout(35000))
  console.log('WORKING:', JSON.stringify(p), (Date.now() - t) + ' ms')
} catch {
  console.log('NOT WORKING: the provider did not return a valid action within the timeout (' + (Date.now() - t) + ' ms).',
    'Check the key, the model name, and GENIE_MODEL_TIMEOUT_MS.')
  process.exit(1)
}
