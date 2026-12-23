// Scripted driver tests exercise bindings and failure handling, never SQL execution.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { postgresEvalStore, postgresRepo, transactionRepo } from '../../src/db/postgres.ts'
import { postgresCheckoutRepo } from '../../src/checkout-store/postgres.ts'
import { createCommerceService } from '../../src/domain/commerce.ts'
import { seed, readCatalog } from '../../src/db/seed.ts'
import { contractSeed } from '../contracts/commerceRepo.contract.ts'
import type { Database, Client } from '../../src/db/transaction.ts'

function recorder(reply: (sql:string) => {rows?:object[],count?:number}) {
  const calls:{sql:string, values:unknown[]}[] = []
  const client:Client = {
    async query<T extends Record<string,unknown>>(text:string,values:unknown[]=[]) {
      const sql = text.trim().replace(/\s+/g,' ')
      calls.push({sql,values})
      const {rows=[],count=rows.length} = reply(sql)
      return {rows:rows as T[],rowCount:count}
    },
    release() { calls.push({sql:'released',values:[]}) },
  }
  const pool:Database = {async connect(){ return client }, query:client.query}
  return {calls,pool}
}

test('staged checkout shares one transaction with cart writes and rolls back a late failure',async()=>{
  for (const fail of [false,true]) {
    const {pool,calls}=recorder(sql=>{
      if (sql.startsWith('UPDATE tg_confirmations') || sql.startsWith('UPDATE tg_carts')) return {count:1}
      if (fail && sql.startsWith('DELETE FROM tg_lines')) throw Error('scripted late failure')
      return {}
    })
    pool.query=async()=>{throw Error('unexpected pool read during transaction')}
    const checkout=postgresCheckoutRepo(pool,postgresRepo(pool),transactionRepo)
    const work=checkout.transaction(async tx=>{
      await tx.lockProfile('fixture')
      await tx.lockConfirmation('preview')
      assert.ok(await tx.markConfirmationUsed('preview',new Date(0)))
      assert.ok(await tx.saveCart('fixture',2,[]))
    })
    if (fail) await assert.rejects(work,/scripted late failure/)
    else await work
    const verbs=calls.map(c=>c.sql.split(' ')[0])
    assert.deepEqual(verbs,['BEGIN','SELECT','SELECT','UPDATE','UPDATE','DELETE',
      ...(fail?['ROLLBACK']:['INSERT','COMMIT']),'released'])
    assert.match(calls[1].sql,/tg_users .*FOR UPDATE/)
    assert.match(calls[2].sql,/tg_confirmations .*FOR UPDATE/)
    assert.match(calls[3].sql,/used_at IS NULL/)
  }
})

test('seed binds both complete datasets, checks readback and rolls back drift',async ()=>{
  const {restaurants,dishes} = readCatalog()
  for (const drift of [false,true]) {
    const {pool,calls} = recorder(sql=>{
      if (sql.startsWith('SELECT data FROM tg_restaurants')) return {rows:restaurants.map(data=>({data}))}
      if (sql.startsWith('SELECT data FROM tg_dishes')) return {rows:dishes.slice(drift?1:0).map(data=>({data}))}
      return {}
    })
    if (drift) await assert.rejects(seed(pool),/Catalog mismatch/)
    else assert.equal((await seed(pool)).dishes,3000)
    const writes = calls.filter(c=>c.sql.startsWith('INSERT'))
    assert.deepEqual(writes.map(c=>JSON.parse(String(c.values[0]))),[restaurants,dishes])
    assert.ok(calls.every(c=>!c.sql.includes('pre-approved')))
    assert.deepEqual(calls.slice(-2).map(c=>c.sql),[drift?'ROLLBACK':'COMMIT','released'])
  }
})

test('both Postgres compositions check the locked version before removal, no line SQL on mismatch',async()=>{
  const {users,dishes,restaurants}=contractSeed()
  const profile=users[0]!
  const data=dishes.find(d=>d.id==='D0001')!
  for (const staged of [false,true]) for (const expected_version of [1,2]) {
    const {pool,calls}=recorder(sql=>{
      if (sql.startsWith('SELECT profile')) return {rows:[{profile}]}
      if (sql.startsWith('SELECT c.version')) return {rows:[{version:2,lines:[{dishId:data.id,quantity:3}]}]}
      if (sql.startsWith('SELECT data FROM tg_dishes')) return {rows:[{data}]}
      if (sql.startsWith('SELECT data FROM tg_restaurants')) return {rows:[{data:restaurants.find(r=>r.id===data.restaurant_id)}]}
      if (sql.startsWith('UPDATE tg_carts')) return {count:1}
      return {}
    })
    pool.query=async()=>{throw Error('unexpected read outside transaction')}
    const base=postgresRepo(pool)
    const service=createCommerceService(staged?postgresCheckoutRepo(pool,base,transactionRepo):base)
    const result=await service.addToCart(profile,{dish_id:data.id,mode:'set',quantity:0,expected_version})
    const lock=calls.findIndex(c=>/tg_carts .*FOR UPDATE/.test(c.sql))
    const read=calls.findIndex(c=>c.sql.startsWith('SELECT c.version'))
    assert.ok(lock>0 && read>lock)
    const updates=calls.filter(c=>c.sql.startsWith('UPDATE tg_carts'))
    const writes=calls.filter(c=>/^(DELETE FROM|INSERT INTO) tg_lines/.test(c.sql))
    if (expected_version===1) {
      assert.ok(!result.ok && result.error.code==='CART_CONFLICT')
      assert.equal(result.error.current_cart?.items[0]?.quantity,3)
      assert.deepEqual([...updates,...writes],[])
    } else {
      assert.ok(result.ok && result.value.version===3 && !result.value.items.length)
      assert.deepEqual(updates.map(c=>c.values),[[profile.userId,2]])
      assert.match(updates[0].sql,/WHERE user_id = \$1 AND version = \$2/)
      assert.equal(writes.length,2)
      assert.ok(calls.indexOf(updates[0])>read && calls.indexOf(writes[0])>calls.indexOf(updates[0]))
    }
  }
})

test('stale compare never replaces lines and failed insert rolls the operation back',async ()=>{
  for (const fail of [false,true]) {
    const {pool,calls} = recorder(sql=>{
      if (sql.startsWith('UPDATE tg_carts')) return {count:Number(fail)}
      if (sql.startsWith('INSERT INTO tg_lines')) throw Error('write failed')
      return {}
    })
    const write = postgresRepo(pool).saveCart('fixture',7,[{dishId:'D0001',quantity:1}])
    if (fail) await assert.rejects(write,/write failed/)
    else assert.equal(await write,false)
    assert.deepEqual(calls[1].values,['fixture',7])
    assert.equal(calls.some(c=>c.sql.startsWith('DELETE')),fail)
    assert.deepEqual(calls.slice(-2).map(c=>c.sql),[fail?'ROLLBACK':'COMMIT','released'])
  }
})

test('a session insertion error cannot commit a partial identity',async ()=>{
  const {pool,calls} = recorder(sql=>{
    if (sql.startsWith('INSERT INTO tg_sessions')) throw Error('session failed')
    return {}
  })
  const store = postgresEvalStore(pool)
  const user = contractSeed().users[0]!
  const session = {userId:user.userId,digest:'f'.repeat(64),expiresAt:new Date(0)}
  await assert.rejects(store.create(user,{...session,userId:'different'}),/mismatch/)
  assert.equal(calls.length,0)
  await assert.rejects(store.create(user,session),/session failed/)
  assert.deepEqual(calls.map(c=>c.sql.split(' ')[0]),['BEGIN','INSERT','INSERT','ROLLBACK','released'])
  assert.deepEqual(calls[2].values,[session.digest,user.userId,session.expiresAt])
})
