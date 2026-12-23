// Unwired candidate for trusted server startup only. Never accept settings from
// a chat request. No environment access, global fetch fallback or startup probe.
import {createGeminiModel} from './gemini.server.ts'
import type {GenieModel} from './contract.ts'

type GeminiInputs = {apiKey:string,fetch:typeof globalThis.fetch}
export type ProviderResult =
  | {status:'disabled'|'unsupported'|'invalid',model:null}
  | {status:'configured',model:GenieModel}

const fields=new Set(['enabled','provider','model','timeoutMs'])
const invalid=():ProviderResult=>({status:'invalid',model:null})

// Resolve private inputs only after an explicit, valid opt-in. A configured
// object means local construction succeeded, not that any service is reachable.
export function configureProvider(settings?:unknown,gemini?:()=>GeminiInputs):ProviderResult {
  const disabled={status:'disabled',model:null} as const
  if (settings==null) return disabled
  try {
    if (typeof settings!=='object'||Array.isArray(settings)) return invalid()
    const config=Object.getOwnPropertyDescriptors(settings)
    if (!Object.hasOwn(config,'enabled')) return disabled
    if (!Object.hasOwn(config.enabled,'value')) return invalid()
    if (config.enabled.value===false) return disabled
    if (config.enabled.value!==true || Reflect.ownKeys(config).some(key=>
      typeof key!=='string'||!fields.has(key)||!Object.hasOwn(config[key],'value'))) return invalid()
    if (!Object.hasOwn(config,'provider')||!Object.hasOwn(config,'model')) return invalid()
    const provider=config.provider.value
    if (typeof provider!=='string'||!provider.trim()) return invalid()
    if (provider!=='gemini') return {status:'unsupported',model:null}
    const model=config.model.value
    const timeoutMs=Object.hasOwn(config,'timeoutMs')?config.timeoutMs.value:undefined
    if (!gemini || typeof model!=='string'||!/^gemini-[A-Za-z0-9][A-Za-z0-9._-]{0,78}$/.test(model)||
        (timeoutMs!==undefined && (!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000))) return invalid()
    const {apiKey,fetch}=gemini()
    return {status:'configured',model:createGeminiModel({model,timeoutMs,apiKey,fetch})}
  } catch {
    // Never pass through supplier exceptions, settings or provider diagnostics.
    return invalid()
  }
}
