// Node-only adapter for OpenAI-compatible chat-completions APIs: xAI Grok and Groq.
// Same contract as gemini.server.ts: the model may return exactly one action from the closed set, every
// argument is schema-checked, restaurant prose never leaves the server, and placement is never an action.
// No environment lookup, implicit fetch or SDK; the operator supplies model, key and fetch.
import {Buffer} from 'node:buffer'
import {versions} from 'node:process'
import type {GenieModel,ModelInput,Proposal} from './contract.ts'
import {actions,contextFor,object,proposal,readJson,SYSTEM_PROMPT} from './gemini.server.ts'

if (typeof window!=='undefined'||!versions.node) throw Error('Server runtime required')

export const OPENAI_COMPATIBLE={
  xai:{url:'https://api.x.ai/v1/chat/completions',model:/^grok-[A-Za-z0-9][A-Za-z0-9._-]{0,78}$/},
  groq:{url:'https://api.groq.com/openai/v1/chat/completions',model:/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/},
} as const
export type CompatibleProvider=keyof typeof OPENAI_COMPATIBLE
export const MAX_TIMEOUT_MS=30000

type Config={provider:CompatibleProvider,model:string,apiKey:string,fetch:typeof fetch,timeoutMs?:number}

// Optional fields accept null, the OpenAI function-calling convention for "not given" that Groq validates
// server-side. A null is dropped before validation, so it can never stand in for a real value.
const tools=Object.entries(actions).map(([name,{description,properties,required}])=>({
  type:'function',function:{name,description,parameters:{type:'object',required,additionalProperties:false,
    properties:Object.fromEntries(Object.entries(properties).map(([key,field])=>
      [key,required.includes(key)?field:{...field,type:[field.type,'null']}]))}},
}))
const withoutNulls=(args:unknown)=>object(args)?Object.fromEntries(Object.entries(args).filter(([,v])=>v!==null)):args

function body(model:string,input:ModelInput) {
  const json=JSON.stringify({
    model,
    messages:[{role:'system',content:SYSTEM_PROMPT},{role:'user',content:JSON.stringify(contextFor(input))}],
    tools, tool_choice:'required', n:1, max_tokens:512, temperature:0,
  })
  if (Buffer.byteLength(json)>24576) throw Error()
  return json
}

function parse(payload:unknown):Proposal {
  if (!object(payload)||!Array.isArray(payload.choices)||payload.choices.length!==1) throw Error()
  const c=payload.choices[0]
  if (!object(c)||!['tool_calls','stop'].includes(String(c.finish_reason))) throw Error()
  const m=c.message
  // Any assistant prose is discarded: only the single validated tool call can leave this adapter.
  if (!object(m)||m.role!=='assistant'||!Array.isArray(m.tool_calls)||m.tool_calls.length!==1) throw Error()
  const call=m.tool_calls[0]
  if (!object(call)||call.type!=='function'||!object(call.function)) throw Error()
  const {name,arguments:raw}=call.function
  if (typeof raw!=='string'||raw.length>4096) throw Error()
  return proposal(name,withoutNulls(JSON.parse(raw)))
}

async function toolUseFailed(response:Response) {
  try {
    const text=await response.text()
    if (text.length>32768) return false
    const body=JSON.parse(text)
    return object(body)&&object(body.error)&&body.error.code==='tool_use_failed'
  } catch { return false }
}

export function createOpenAICompatibleModel(config:Config):GenieModel {
  const {provider,model,apiKey,fetch:send,timeoutMs=12000}=config
  const target=Object.hasOwn(OPENAI_COMPATIBLE,provider)?OPENAI_COMPATIBLE[provider]:undefined
  if (!target||typeof model!=='string'||!target.model.test(model)||
      typeof apiKey!=='string'||!/^[!-~]{1,256}$/.test(apiKey)||typeof send!=='function'||
      !Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>MAX_TIMEOUT_MS) throw Error('Invalid provider configuration')
  return {async decide(input,caller) {
    const timer=new AbortController()
    const signal=AbortSignal.any([caller,timer.signal])
    const timeout=setTimeout(()=>timer.abort(),timeoutMs)
    let interrupt:(()=>void)|undefined
    try {
      signal.throwIfAborted()
      const json=body(model,input)
      const cancelled=new Promise<never>((_,reject)=>{
        interrupt=()=>reject(Error())
        signal.addEventListener('abort',interrupt,{once:true})
      })
      const attempt=()=>send(target.url,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal,
        headers:{'content-type':'application/json','authorization':'Bearer '+apiKey},body:json})
      // One retry, only when the provider itself rejected a malformed tool call (Groq: 400 tool_use_failed).
      // Any other status, or a second rejection, fails closed.
      const request=attempt().then(async response=>{
        if (response.status===400&&await toolUseFailed(response)) response=await attempt()
        return parse(await readJson(response,signal))
      })
      return await Promise.race([request,cancelled])
    } catch {
      throw Error('Model request unavailable')
    } finally {
      clearTimeout(timeout)
      if (interrupt) signal.removeEventListener('abort',interrupt)
    }
  }}
}
