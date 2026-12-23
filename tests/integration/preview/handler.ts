// Local harness only. No SDK, network egress, Next runtime, pg, cookies or real credentials.
import { readFileSync } from 'node:fs'
import { gateMcpRequest } from '../../../src/mcp/http.ts'
import { createToolHandler } from '../../../src/mcp/tools.ts'
import { offline } from '../offline.ts'

const assets = new Map([
  ['/', ['index.html','text/html']],
  ['/style.css',['style.css','text/css']],
  ['/client.js',['client.js','text/javascript']],
])

export function makePreview(origin:string) {
  const {auth,service} = offline()
  const tools = createToolHandler(service)
  return async function handle(req:Request) {
    const {pathname} = new URL(req.url)
    const asset = assets.get(pathname)
    if (req.method === 'GET' && asset) {
      return new Response(readFileSync(new URL(asset[0],import.meta.url),'utf8'),{headers:{
        'Content-Type':asset[1]+'; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      }})
    }
    if (req.method !== 'POST' || !['/profile','/call'].includes(pathname)) return new Response(null,{status:404})
    if (req.headers.get('origin') !== origin) return new Response(null,{status:403})
    if (pathname==='/profile') return auth.post(req)
    const gate = await gateMcpRequest(req,new Set([origin]),auth)
    if (!gate.ok) return gate.response
    const body = await req.json().catch(()=>null)
    const result = await tools.call(gate.user,body?.name,body?.args)
    return Response.json(result,{status:result ? 200 : 400,headers:{'Cache-Control':'no-store'}})
  }
}
