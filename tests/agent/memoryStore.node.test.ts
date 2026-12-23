// R32 (G2): preference memory across sessions of one account. Restrictions are never part of it.
import assert from 'node:assert/strict'
import test from 'node:test'
import {decodeMemory,encodeMemory,memoryPreferenceStore,type Memory} from '../../src/agent/memoryStore.ts'
import {createChat,type Session} from '../../src/agent/chat.ts'
import type {GenieModel} from '../../src/agent/contract.ts'
import {fixture,now} from './fixture.ts'

test('R32 · memory codec round-trips tastes, the opt-in and recent orders, and rejects malformed rows', ()=>{
  const m:Memory={tastes:{like:'paneer',also:['dosa'],dislikes:new Set(['mushroom']),spice:'mild'},useHistory:true,recentOrders:['O-1','O-2']}
  const back=decodeMemory(encodeMemory(m))!
  assert.equal(back.tastes.like,'paneer')
  assert.deepEqual(back.tastes.also,['dosa'])
  assert.deepEqual([...back.tastes.dislikes],['mushroom'])
  assert.equal(back.tastes.spice,'mild')
  assert.deepEqual(back.recentOrders,['O-1','O-2'])
  assert.equal(back.useHistory,true)
  // Order ids never outlive the opt-in.
  assert.deepEqual(decodeMemory(encodeMemory({...m,useHistory:false}))!.recentOrders,[])
  for (const bad of ['{', 'null', '[]', '{"useHistory":true}', JSON.stringify({useHistory:'yes',tastes:{dislikes:[]},recentOrders:[]}),
    JSON.stringify({useHistory:true,tastes:{dislikes:['x'.repeat(41)]},recentOrders:[]}),
    JSON.stringify({useHistory:true,tastes:{dislikes:[],spice:'hot'},recentOrders:[]}),
    JSON.stringify({useHistory:true,tastes:{dislikes:[]},recentOrders:['bad id!']})])
    assert.equal(decodeMemory(bad),undefined,bad)
  // No restriction field is ever written.
  assert.doesNotMatch(encodeMemory(m),/allerg|diet|hold|limits/i)
})

test('R32 · a new session for the same account starts with the saved tastes; changes are saved', async()=>{
  const memory=memoryPreferenceStore()
  await memory.save('k-shared',{tastes:{like:'rice',dislikes:new Set(['curry']),spice:'spicy'},useHistory:true,recentOrders:[]})
  const f=fixture()
  const origin='http://127.0.0.1:3000'
  const model:GenieModel={async decide(){return {tool:'view_cart'}}}
  let sessionKey='k-shared'
  const handler=createChat({origin,model,now:()=>now,memory,session:async()=>({key:sessionKey,profileVersion:1,expires:now+600000,
    async open(){return {...f.tools,async close(){}}}}) as Session})
  const post=(message:string,cursor='')=>handler(new Request(origin+'/api/chat',{method:'POST',
    headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({message,cursor})}))
  const sync=(await (await post('')).text()).split('\n').filter(Boolean).map(l=>JSON.parse(l))
  const done=sync.find(e=>e.type==='done')
  assert.equal(done.useHistory,true,'opt-in restored from memory')
  // A stated taste changes the saved memory for the account.
  await (await post('I dislike spicy food',done.cursor)).text()
  const saved=await memory.load('k-shared')
  assert.equal(saved?.tastes.spice,'mild','saved spicy → stated dislike of spicy food → mild')
  assert.equal(saved?.tastes.like,'rice','other saved tastes carried into the session and kept')
  // A session with no saved memory starts fresh.
  sessionKey='k-other'
  const fresh=(await (await post('')).text()).split('\n').filter(Boolean).map(l=>JSON.parse(l))
  assert.equal(fresh.find(e=>e.type==='done').useHistory,false)
})
