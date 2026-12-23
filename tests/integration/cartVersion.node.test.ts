// Synthetic profiles, scripted proposals, two independent handlers on one in-memory store.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createCommerceService} from '../../src/domain/commerce.ts'
import type {UserContext} from '../../src/domain/types.ts'
import {createToolHandler} from '../../src/mcp/tools.ts'
import {INPUT_SCHEMAS} from '../../src/mcp/schemas.ts'
import {check} from '../mcp/schemaLite.ts'
import {fixture} from '../agent/fixture.ts'
import {offline} from './offline.ts'

const user:UserContext={userId:'owner',profileVersion:1,diet:'veg',allergens:[],unrecognizedAllergens:[],
  city:'Bengaluru',budget:2000,address:{source:'city_centroid',label:'Fixture',lat:13,lng:77.6}}
const line={dish_id:'D0001'}
const set=(quantity:number,expected_version:number)=>({...line,mode:'set',quantity,expected_version})
function world(){
  const {repo,service}=offline()
  repo.setProfile(user)
  const a=createToolHandler(service)
  const b=createToolHandler(createCommerceService(repo))
  return {repo,service,a,b,cart:()=>repo.getCart(user.userId)}
}

test('set requires the reviewed version in schema, service and direct MCP, even on an empty cart',async()=>{
  const {a,service,cart}=world()
  for (const quantity of [0,2]) {
    const bare={...line,mode:'set',quantity}
    const invalid=[bare,...[-1,0.5,'0',null,false,Number.MAX_SAFE_INTEGER+1].map(expected_version=>({...bare,expected_version}))]
    for (const input of invalid) {
      assert.ok(check(INPUT_SCHEMAS.add_to_cart,input).length)
      const r=await service.addToCart(user,input)
      assert.ok(!r.ok && r.error.code==='VALIDATION' && r.error.details?.field==='expected_version')
      const response=await a.call(user,'add_to_cart',input)
      assert.equal(response?.isError,true)
      assert.deepEqual(response?.structuredContent.error,r.error)
    }
    for (const input of [Object.assign(Object.create({expected_version:0}),bare),{...bare,expected_version:NaN}])
      assert.equal((await service.addToCart(user,input)).ok,false)
    assert.deepEqual(check(INPUT_SCHEMAS.add_to_cart,set(quantity,0)),[])
  }
  assert.deepEqual(await cart(),{userId:user.userId,version:0,lines:[]})
  assert.equal((await service.addToCart(user,set(0,0))).ok,true)
  assert.equal((await cart()).version,0)
  assert.equal((await service.addToCart(user,set(1,0))).ok,true)
  assert.equal((await cart()).version,1)
})

test('two handlers submit competing absolute edits at one version, only one commits',async()=>{
  const {a,b,service,cart,repo}=world()
  const other={...user,userId:'other'}
  repo.setProfile(other)
  await service.addToCart(other,line)
  await service.addToCart(user,line)
  const results=await Promise.all([a.call(user,'add_to_cart',set(3,1)),b.call(user,'add_to_cart',set(0,1))])
  assert.equal(results.filter(r=>r?.isError===false).length,1)
  const winner=results.find(r=>!r?.isError)!
  const loser=results.find(r=>r?.isError)!
  const conflict=loser.structuredContent.error as {code:string,current_cart:unknown}
  assert.equal(conflict.code,'CART_CONFLICT')
  assert.deepEqual(conflict.current_cart,winner.structuredContent)
  assert.equal((await cart()).version,2)
  assert.deepEqual((await cart()).lines,results[0]?.isError?[]:[{dishId:'D0001',quantity:3}])
  assert.deepEqual(await repo.getCart(other.userId),{userId:other.userId,version:1,lines:[{dishId:'D0001',quantity:1}]})
})

test('old versions fail even for a missing line, identical restored cart, unrelated edit or pinned add',async()=>{
  const {service,cart,repo}=world()
  const write=(input:object)=>service.addToCart(user,input)
  assert.ok((await write(line)).ok)
  assert.ok((await write(set(0,1))).ok)
  const missing=await write(set(0,1))
  assert.ok(!missing.ok && missing.error.code==='CART_CONFLICT')
  assert.ok((await write(line)).ok)
  const restored=await write(set(0,1))
  assert.ok(!restored.ok && restored.error.code==='CART_CONFLICT')
  assert.ok((await write({dish_id:'D0013'})).ok)
  const before=await cart()
  repo.faults.casFailures=1
  for (const input of [set(0,3),set(4,3),{...line,expected_version:3}]) {
    const stale=await write(input)
    assert.ok(!stale.ok && stale.error.code==='CART_CONFLICT')
    assert.equal(stale.error.current_cart?.version,4)
    assert.equal(repo.faults.casFailures,1,'stale edit must not reach saveCart')
  }
  const pinned=await write({...line,expected_version:4})
  assert.ok(!pinned.ok && pinned.error.code==='CART_CONFLICT')
  assert.equal(repo.faults.casFailures,0)
  assert.deepEqual(await cart(),before)
  repo.faults.casFailures=1
  assert.ok((await write(line)).ok,'legacy additive retries remain available')
  assert.equal((await cart()).version,5)
})

test('two Genie sessions, B commits after A reads but before A removes, fresh intent required',async()=>{
  const {a,b,service,cart}=world()
  assert.ok((await service.addToCart(user,line)).ok)
  const first=fixture(),second=fixture()
  const edits:unknown[]=[]
  for (const [session,handler] of [[first,a],[second,b]] as const) {
    session.tools.checkout=false
    session.tools.call=async(name,args)=>{
      if (name==='add_to_cart') {
        edits.push(args)
        if (session===first && edits.length===1) {
          await second.send('make it three',{tool:'add_to_cart',mode:'set',quantity:3})
          assert.equal((await cart()).lines[0]?.quantity,3)
        }
      }
      const r=await handler.call(user,name,args)
      assert.ok(r)
      return {isError:r.isError,data:r.structuredContent}
    }
  }
  await first.send('')
  await second.send('')
  const remove={tool:'add_to_cart',mode:'set',quantity:0,expected_version:2} as const
  const response=await first.send('remove D0001',remove)
  assert.deepEqual(edits,[set(0,1),set(3,1)],'ignore the version injected by the model')
  assert.ok(response.some(e=>e.type==='text' && /did not apply/.test(e.text)))
  assert.ok(response.some(e=>e.type==='trace' && e.tool==='add_to_cart' && e.status==='refused'))
  assert.equal(response.filter(e=>e.type==='cart').at(-1)?.cart?.items[0]?.quantity,3)
  await first.send('yes')
  assert.equal(edits.length,2)
  assert.deepEqual(await cart(),{userId:user.userId,version:2,lines:[{dishId:'D0001',quantity:3}]})
  await first.send('remove D0001',remove)
  assert.deepEqual(edits[2],set(0,2))
  assert.deepEqual(await cart(),{userId:user.userId,version:3,lines:[]})
})
