import test from 'node:test'
import assert from 'node:assert/strict'
import {offline} from '../integration/offline.ts'
import {createMcpRoute} from '../../src/mcp/sdkServer.ts'
import {openMcp} from '../../src/agent/mcp.ts'
import {fixture,menu,add,preview} from './fixture.ts'

test('Genie S1 client → authenticated SDK route using in-process fetch and memory fixtures',async t=>{
  const origin='http://127.0.0.1:3000'
  const {auth,issue,time,repo}=offline()
  const route=createMcpRoute({auth,repo,clock:{now:()=>new Date(time.ms)}},{env:{APP_ORIGIN:origin}})
  t.mock.method(globalThis,'fetch',async(url:URL,init:RequestInit)=>{
    const request=new Request(url,init)
    assert.equal(request.url,origin+'/mcp')
    assert.equal(request.redirect,'error')
    return route(request)
  })
  const identity=await issue({city:'Bengaluru',diet:'veg',allergens:[],budget:500})
  assert.equal(identity.status,200)
  const {token}=await identity.json()
  const signal=new AbortController().signal
  await assert.rejects(openMcp('http://outside.invalid',token,signal))
  const connected=await openMcp(origin,token,signal)
  try {
    const f=fixture()
    Object.assign(f.tools,connected)
    assert.equal(connected.checkout,false)
    await f.send('menu R001',menu)
    assert.ok(f.state.choices.some(c=>c.id==='D0001'))
    const result=await f.send('add D0001',add)
    assert.equal(result.filter(r=>r.type==='cart').at(-1)?.cart?.total,343)
    const refusal=await f.send('checkout',preview)
    assert.ok(!refusal.some(r=>r.type==='trace'&&r.tool==='preview_order'))
    await assert.rejects(connected.call('place_order',{}))
    await auth.revoke(token)
    await assert.rejects(connected.call('view_cart',{}))
  } finally {await connected.close()}
})
