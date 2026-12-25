// Use the app's S1 route factory and real SDK codecs. Only fetch, time and storage are local doubles.
import { test, expect, vi } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createMcpRoute } from '../../src/mcp/sdkServer.ts'
import { MAX_MCP_BODY_BYTES } from '../../src/mcp/http.ts'
import { S1_TOOL_NAMES } from '../../src/domain/types.ts'
import { offline } from './offline.ts'

const url = new URL('http://127.0.0.1/mcp')
const profile = {city:'Bengaluru',diet:'veg',allergens:['peanut'],budget:500}

function fixture() {
  const {auth, issue, repo, time} = offline()
  const clock = {now:()=>new Date(time.ms)}
  const send = createMcpRoute({repo,auth,clock},{env:{APP_ORIGIN:url.origin}})
  async function identity(allergens:string[] = []) {
    const response = await issue({...profile,allergens})
    expect(response.status).toBe(200)
    const {token} = await response.json()
    const user = await auth.resolveBearer(token)
    if (!user) throw Error('Fixture setup failed')
    return {token,user}
  }
  return {send,identity,auth,repo,time}
}

for (const mode of ['legacy','auto'] as const) {
  test('Streamable HTTP SDK '+mode+' · authenticate each call, edit, reject, isolate and remove',async()=>{
    const {send,identity,repo} = fixture()
    const [a,b,hold] = await Promise.all([identity(),identity(),identity(['sesame'])])
    let active = a
    const client = new Client({name:'twiggy-test',version:'1'},{versionNegotiation:{mode}})
    const transport = new StreamableHTTPClientTransport(url,{fetch:async (input,init)=>{
      const req = new Request(input,init)
      expect(req.url).toBe(url.href)
      req.headers.set('authorization','Bearer '+active.token)
      return send(req)
    }})
    const call = async (name:string,args:Record<string,unknown>={},error=false)=>{
      const result = await client.callTool({name,arguments:args})
      expect(!!result.isError).toBe(error)
      const payload = result.structuredContent
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw Error('Expected a structured object')
      return payload as Record<string,unknown>
    }
    try {
      await client.connect(transport)
      expect(client.getNegotiatedProtocolVersion()).toBe(mode==='auto'?'2026-07-28':'2025-11-25')
      const list = await client.listTools()
      expect(list.tools.map(t=>t.name)).toEqual([...S1_TOOL_NAMES])
      for (const tool of list.tools) {
        expect(tool.inputSchema.type).toBe('object')
        expect(tool.outputSchema?.type).toBe('object')
      }
      const search = await call('search_restaurants',{query:'Chaat Hub 1',max_price:343})
      expect(search.restaurants).toContainEqual(expect.objectContaining({id:'R001'}))
      expect((await call('get_menu',{restaurant_id:'R001'})).dishes).toHaveLength(25)
      expect(await call('add_to_cart',{dish_id:'D0001'})).toMatchObject({total:343,version:1})
      for (const [args,code] of [
        [{dish_id:'D0002'},'DIET_CONFLICT'],
        [{dish_id:'D0001',price:0},'VALIDATION'],
      ] as const) {
        expect(await call('add_to_cart',args,true)).toMatchObject({error:{code}})
      }
      expect(await repo.getCart(a.user.userId)).toMatchObject({version:1,lines:[{dishId:'D0001',quantity:1}]})
      active=b
      expect(await call('view_cart')).toMatchObject({version:0,total:0})
      active=await identity(profile.allergens)
      expect(await call('add_to_cart',{dish_id:'D0010'},true)).toMatchObject({error:{code:'ALLERGEN_CONFLICT'}})
      // R46 (D-17): an untagged dish is allowed for a recognised allergy, with the tag note on the result.
      expect(await call('add_to_cart',{dish_id:'D0001'})).toMatchObject({version:1,
        active_restrictions:{allergens:['peanut'],allergen_note:expect.stringMatching(/can't confirm every ingredient or kitchen cross-contact/)}})
      active=hold
      expect(await call('search_restaurants')).toMatchObject({reason:'UNSUPPORTED_ALLERGEN',restaurants:[]})
      expect(await call('add_to_cart',{dish_id:'D0001'},true)).toMatchObject({error:{code:'UNSUPPORTED_ALLERGEN'}})
      active=a
      expect(list.tools.find(t=>t.name==='add_to_cart')?.inputSchema).toMatchObject({
        properties:{expected_version:{type:'integer',minimum:0}},anyOf:expect.any(Array),
      })
      const remove={dish_id:'D0001',quantity:0,mode:'set'}
      expect(await call('add_to_cart',remove,true)).toMatchObject({error:{code:'VALIDATION',details:{field:'expected_version'}}})
      expect(await call('add_to_cart',{...remove,quantity:2,expected_version:1})).toMatchObject({version:2,total:686})
      expect(await call('add_to_cart',{...remove,expected_version:1},true)).toMatchObject({
        error:{code:'CART_CONFLICT',current_cart:{version:2,total:686,items:[{quantity:2}]}},
      })
      expect(await call('view_cart')).toMatchObject({version:2,total:686})
      expect(await call('add_to_cart',{...remove,expected_version:2})).toMatchObject({version:3,total:0})
      expect(await call('view_cart')).toMatchObject({version:3,items:[]})
    } finally {
      await client.close()
    }
  })
}

test('Oversize, foreign, wrong method, revoked and expired requests cannot start a cart write',async()=>{
  const {send,auth,identity,repo,time} = fixture()
  const {token} = await identity()
  const other = await identity()
  const transaction = vi.spyOn(repo,'transaction')
  const edit = JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'add_to_cart',arguments:{dish_id:'D0001'}}})
  const headers = {authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'}
  const post = (body:string,origin=url.origin)=>send(new Request(url,{method:'POST',body,headers:{...headers,origin}}))
  expect((await send(new Request(url))).status).toBe(405)
  expect((await post(edit,'https://example.org')).status).toBe(403)
  expect((await post(edit.padEnd(MAX_MCP_BODY_BYTES+1))).status).toBe(413)
  await auth.revoke(token)
  expect((await post(edit)).status).toBe(401)
  headers.authorization = 'Bearer '+other.token
  time.ms += 86_400_000
  expect((await post(edit)).status).toBe(401)
  expect(transaction).not.toHaveBeenCalled()
})
