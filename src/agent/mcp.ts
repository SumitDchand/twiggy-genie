import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client'
import {S1_TOOL_NAMES,BRIEF_TOOL_NAMES} from '../domain/types.ts'
import type {Tools} from './contract.ts'

// Server only. No URL, identity or tool definition is supplied by the browser or model.
// Keep S2 off even if another deployment accidentally advertises checkout early.
// checkout: the server's TWIGGY_CHECKOUT switch (src/server/features.ts); off unless explicitly passed true.
export async function openMcp(origin:string,bearer:string,signal:AbortSignal,opts:{checkout?:boolean}={}) {
  const endpoint=new URL('/mcp',origin)
  if (endpoint.origin!==origin || (endpoint.protocol!=='https:' &&
      !(endpoint.protocol==='http:' && ['127.0.0.1','localhost'].includes(endpoint.hostname)))) throw Error()
  const client=new Client({name:'twiggy-genie',version:'0.1.0'})
  const transport=new StreamableHTTPClientTransport(endpoint,{
    fetch:async (url,init)=>{
      if (new URL(url).href!==endpoint.href) throw Error()
      const headers=new Headers(init?.headers)
      headers.set('authorization','Bearer '+bearer)
      return fetch(url,{...init,headers,cache:'no-store',redirect:'error',credentials:'omit',
        signal:AbortSignal.any([signal,AbortSignal.timeout(12000),...(init?.signal?[init.signal]:[])])})
    },
  })
  try {
    await client.connect(transport)
    const names=new Set((await client.listTools()).tools.map(t=>t.name))
    if (!S1_TOOL_NAMES.every(n=>names.has(n))) throw Error()
    const checkoutApproved=opts.checkout===true
    const checkout=checkoutApproved && BRIEF_TOOL_NAMES.every(n=>names.has(n))
    const allowed:readonly string[]=checkout?BRIEF_TOOL_NAMES:S1_TOOL_NAMES
    const call:Tools['call']=async (name,args)=>{
      if (!allowed.includes(name) || !names.has(name)) throw Error()
      const r=await client.callTool({name,arguments:args})
      return {isError:r.isError===true,data:r.structuredContent}
    }
    return {call,checkout,close:()=>client.close()}
  } catch {
    await client.close().catch(()=>{})
    throw Error('MCP unavailable')
  }
}
