// R7 compatibility check. Scripted proposals and in-memory auth/storage, no SDK, route or provider.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import {offline} from '../integration/offline.ts'
import {fixture,menu,preview} from './fixture.ts'

test('Genie and the eight-tool registry bind both approvals to a real catalog cart',async()=>{
  const f=fixture()
  const {service,repo,auth,issue,time}=offline()
  f.stats.time=time.ms
  const response=await issue({city:'Bengaluru',diet:'veg',allergens:[],budget:1000})
  assert.equal(response.status,200)
  const {token}=await response.json()
  let n=0
  const registry=createMcpToolHandler({commerce:service,checkout:createCheckoutService(
    repo,{now:()=>new Date(f.stats.time)},()=>'fixture-'+(++n))})
  f.tools.call=async(name,args)=>{
    const user=await auth.resolveBearer(token)
    assert.ok(user)
    const result=await registry.call(user,name,args)
    assert.ok(result)
    return {isError:result.isError,data:result.structuredContent}
  }
  await f.send('menu R001',menu)
  assert.ok(f.state.choices.some(c=>c.id==='D0001'))
  const add=await f.send('add 6 D0001',{tool:'add_to_cart',mode:'add',quantity:6,dish_id:'D0001'})
  assert.equal(add.filter(e=>e.type==='cart').at(-1)?.cart?.total,2058)
  const review=await f.send('checkout',preview)
  const offer=review.find(e=>e.type==='preview')
  assert.deepEqual(offer?.summary.reasons,['ABOVE_2000','OVER_BUDGET'])
  assert.deepEqual(repo.counts(),{confirmations:1,challenges:0,orders:0})
  const first=await f.send('yes')
  assert.ok(first.some(e=>e.type==='preview'&&e.again))
  assert.deepEqual(repo.counts(),{confirmations:1,challenges:1,orders:0})
  assert.doesNotMatch(JSON.stringify([f.events,f.inputs]),/fixture-[12]|confirmation_id|challenge_id/)
  const second=await f.send('yes')
  assert.equal(second.filter(e=>e.type==='cart').at(-1)?.cart?.total,0)
  await f.send('yes')
  assert.deepEqual(repo.counts(),{confirmations:1,challenges:1,orders:1})
  const id=f.state.lastOrder
  assert.ok(id)
  assert.equal((await repo.getOrder(id))?.total,2058)
  await f.send('track it',{tool:'track_order'})
  await f.send('cancel it',{tool:'request_cancel'})
  assert.equal((await repo.getOrder(id))?.cancelledAt,null)
  await f.send('yes')
  assert.equal((await repo.getOrder(id))?.cancelledAt?.getTime(),f.stats.time)
})
