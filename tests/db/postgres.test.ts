// Integration only. Each case owns a newly created schema in a dedicated local DB.
// No truncation, reuse of caller tables or fallback to development credentials.
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test, expect } from 'vitest'
import { openPool } from '../../src/db/pool.ts'
import { postgresRepo, postgresEvalStore, transactionRepo } from '../../src/db/postgres.ts'
import { bootstrap, seed } from '../../src/db/seed.ts'
import { inTransaction } from '../../src/db/transaction.ts'
import { createEvalAuth } from '../../src/auth/eval.ts'
import { createAccountHandler } from '../../src/auth/accounts.ts'
import { postgresAccounts } from '../../src/db/accounts.ts'
import { createCommerceService } from '../../src/domain/commerce.ts'
import { runCommerceRepoContract } from '../contracts/commerceRepo.contract.ts'

type Pool = ReturnType<typeof openPool>
function testUrl() {
  const raw = process.env.TEST_DATABASE_URL
  if (!raw) throw new Error('Dedicated TEST_DATABASE_URL required')
  const url = new URL(raw)
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1'
    || url.pathname !== '/twiggy_test' || url.search || url.hash) throw new Error('Only loopback twiggy_test is allowed')
  return raw
}

async function isolated(run: (db: Pool, reconnect: () => Pool) => Promise<void>) {
  const url = testUrl()
  const schema = 'tg_test_' + randomUUID().replaceAll('-','')
  const admin = openPool(url)
  try {
    const db = await admin.query('SELECT current_database() AS name')
    expect(db.rows[0].name).toBe('twiggy_test')
    await admin.query('CREATE SCHEMA ' + schema)
    const connections = new Set<Pool>()
    const reconnect = () => {
      const pool = openPool(url,schema)
      connections.add(pool)
      return pool
    }
    try {
      const pool = reconnect()
      expect((await pool.query('SELECT current_schema() AS name')).rows[0].name).toBe(schema)
      await run(pool,reconnect)
    } finally {
      await Promise.all([...connections].map(pool=>pool.end()))
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    }
  } finally {
    await admin.end()
  }
}

// The registrar does not pass the test context to makeRepo. Bind its factory
// per invocation with AsyncLocalStorage to avoid cross-test globals.
const active = new AsyncLocalStorage<Pool>()
runCommerceRepoContract(async ({restaurants,dishes,users})=>{
  const pool = active.getStore()
  if (!pool) throw new Error('Missing isolated fixture')
  await inTransaction(pool,async db=>{
    await bootstrap(db,restaurants,dishes)
    for (const u of users) await db.query('INSERT INTO tg_users (id,profile) VALUES ($1,$2::jsonb)',[u.userId,JSON.stringify(u)])
  })
  return postgresRepo(pool)
}, (name,fn)=>test(name,()=>isolated(pool=>active.run(pool,fn)),20000))

test('A-1/4/5 and I-2/3 seed twice, persist across pools, isolate and enforce a changed profile', async () => {
  await isolated(async (pool,reconnect)=>{
    const counts = await seed(pool)
    expect(counts).toMatchObject({restaurants:120,dishes:3000,closed:9})
    expect(await seed(pool)).toEqual(counts)
    const repo = postgresRepo(pool)
    const store = postgresEvalStore(pool)
    const clock = {now:()=>new Date()}
    let sequence = 0
    const auth = createEvalAuth(store,repo,clock,()=>({
      userId:'fixture-'+ ++sequence, token: String(sequence).padStart(43,'0'),
    }))
    const service = createCommerceService(repo)
    const body = JSON.stringify({diet:'veg',allergens:[],city:'Bengaluru',budget:500})
    async function issue() {
      const result = await auth.post(new Request('http://localhost/api/eval/token',{method:'POST',body}))
      expect(result.status).toBe(200)
      const {token} = await result.json()
      const user = await auth.resolveBearer(token)
      if (!user) throw new Error('Unknown fixture')
      return {token,user}
    }
    const [a,b] = await Promise.all([issue(),issue()])
    const input = {dish_id:'D0001'}
    const edits = await Promise.all([service.addToCart(a.user,input),service.addToCart(a.user,input)])
    expect(edits.every(e=>e.ok)).toBe(true)
    const fresh = postgresRepo(reconnect())
    expect(await fresh.getCart(a.user.userId)).toMatchObject({version:2,lines:[{dishId:'D0001',quantity:2}]})
    expect(await fresh.getCart(b.user.userId)).toMatchObject({version:0,lines:[]})
    await inTransaction(pool,async db=>{
      const next = {...a.user,profileVersion:2,unrecognizedAllergens:['sesame']}
      await db.query('UPDATE tg_users SET profile=$1::jsonb WHERE id=$2',[JSON.stringify(next),a.user.userId])
    })
    expect(await service.addToCart(a.user,input)).toMatchObject({ok:false,error:{code:'UNSUPPORTED_ALLERGEN'}})
    expect(await auth.resolveBearer(a.token)).toMatchObject({profileVersion:2})
    await auth.revoke(a.token)
    expect(await auth.resolveBearer(a.token)).toBeNull()
    expect(await auth.resolveBearer(b.token)).toEqual(b.user)
  })
},30000)

test('S3 signup rollback, account readback, concurrent edits and revocation through the commerce resolver', async ()=>{
  await isolated(async (pool,reconnect)=>{
    await seed(pool)
    await pool.query(readFileSync(new URL('../../src/db/accounts.sql',import.meta.url),'utf8'))
    const origin='https://twiggy.invalid'
    const clock={now:()=>new Date()}
    const repo=postgresRepo(pool)
    const web=createAccountHandler(postgresAccounts(pool),repo,clock,origin)
    const auth=createEvalAuth(postgresEvalStore(reconnect()),repo,clock)
    const post=(fields:Record<string,string>,cookie='')=>web(new Request(origin+'/api/auth',{
      method:'POST',headers:{origin,cookie},body:new URLSearchParams(fields),
    }))
    const profile={address:'1 Sample Lane',city:'Bengaluru',allergens:'',diet:'veg',budget:'500'}
    const identity={username:'fixture_user',password:'synthetic form input for tests'}
    const signup={action:'signup',...identity,...profile}
    const pair=await Promise.all([post(signup),post(signup)])
    expect(pair.map(r=>r.status).sort()).toEqual([201,409])
    expect((await pool.query('SELECT id FROM tg_users')).rowCount).toBe(1)
    const created=pair.find(r=>r.status===201)!
    const cookie=created.headers.get('set-cookie')!.split(';')[0]
    const token=cookie.split('=')[1]
    const original=await auth.resolveBearer(token)
    if (!original) throw Error('Web identity unavailable to commerce')
    const service=createCommerceService(repo)
    expect((await service.addToCart(original,{dish_id:'D0001'})).ok).toBe(true)
    const {editKey}=await created.json()
    const edits=await Promise.all(['sesame','mustard'].map(allergens=>
      post({...profile,action:'update',editKey,allergens},cookie)))
    expect(edits.map(r=>r.status).sort()).toEqual([200,409])
    expect(await service.addToCart(original,{dish_id:'D0001'})).toMatchObject({ok:false,error:{code:'UNSUPPORTED_ALLERGEN'}})
    const login=await post({action:'login',...identity})
    expect(login.status).toBe(200)
    const second=login.headers.get('set-cookie')!.split(';')[0].split('=')[1]
    expect(await auth.resolveBearer(second)).toMatchObject({userId:original.userId,profileVersion:2})
    expect(await repo.getCart(original.userId)).toMatchObject({version:1})
    expect((await post({action:'logout'},cookie)).status).toBe(200)
    expect(await auth.resolveBearer(token)).toBeNull()
    expect(await auth.resolveBearer(second)).toMatchObject({profileVersion:2})
  })
},30000)

test('duplicate digest rolls back the user and a bad FK rolls back the cart version', async ()=>{
  await isolated(async pool=>{
    await seed(pool)
    const store = postgresEvalStore(pool)
    const user = {userId:'first',city:'Kolkata',address:null,diet:'veg' as const,allergens:[],unrecognizedAllergens:[],budget:0,profileVersion:1}
    const session = {userId:user.userId,digest:'a'.repeat(64),expiresAt:new Date(0)}
    await store.create(user,session)
    await expect(store.create({...user,userId:'other'},{...session,userId:'other'})).rejects.toMatchObject({code:'23505'})
    expect((await pool.query('SELECT id FROM tg_users')).rows).toEqual([{id:'first'}])
    const repo = postgresRepo(pool)
    await expect(repo.saveCart('first',0,[{dishId:'D9999',quantity:1}])).rejects.toMatchObject({code:'23503'})
    expect(await repo.getCart('first')).toEqual({userId:'first',version:0,lines:[]})
  })
},30000)

test('driver reports rollback when the callback accidentally catches an SQL error', async () => {
  await isolated(async pool => {
    await pool.query('CREATE TABLE tg_test_write(id integer PRIMARY KEY)')
    await expect(inTransaction(pool,async db=>{
      await db.query('INSERT INTO tg_test_write VALUES (1)')
      try {
        await db.query('INSERT INTO tg_test_write VALUES (1)')
      } catch {
        // Deliberately leave the transaction aborted. COMMIT must not return this success.
        return true
      }
    })).rejects.toThrow(/commit/i)
    expect((await pool.query('SELECT id FROM tg_test_write')).rows).toEqual([])
  })
},20000)

test('a removal waiting on the cart row rejects a newer committed quantity without deleting it', async () => {
  await isolated(async pool=>{
    await seed(pool)
    const user = {
      userId:'blocked-removal', profileVersion:1, diet:'veg' as const, allergens:[], unrecognizedAllergens:[],
      city:'Bengaluru', budget:2000, address:{source:'city_centroid' as const, label:'Fixture',lat:13,lng:77.6},
    }
    await pool.query('INSERT INTO tg_users(id,profile) VALUES ($1,$2::jsonb)',[user.userId,JSON.stringify(user)])
    const repo = postgresRepo(pool)
    const service = createCommerceService(repo)
    const line = {dish_id:'D0001'}
    expect(await service.addToCart(user,line)).toMatchObject({ok:true,value:{version:1}})
    const remove = {...line,mode:'set',quantity:0,expected_version:1}
    const editor = await pool.connect()
    const waiter = await pool.connect().catch(error=>{editor.release();throw error})
    let queued:Promise<{result:unknown} | {error:unknown}> | undefined
    try {
      await editor.query('BEGIN')
      // Hold only the cart lock so the competing request can pass lockProfile.
      const tx = transactionRepo(editor)
      await tx.lockCart(user.userId)
      expect(await tx.saveCart(user.userId,1,[{dishId:'D0001',quantity:3}])).toBe(true)
      const pid = (await waiter.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      const waitingService = createCommerceService(postgresRepo({
        query:pool.query.bind(pool),
        async connect(){return {query:waiter.query.bind(waiter),release(){}}},
      }))
      queued = waitingService.addToCart(user,remove).then(result=>({result}),error=>({error}))
      await expect.poll(async()=>{
        const {rows} = await editor.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked',[pid])
        return rows[0].blocked
      },{timeout:3000,interval:25}).toBe(true)
      await editor.query('COMMIT')
      const outcome = await queued
      if ('error' in outcome) throw outcome.error
      expect(outcome.result).toMatchObject({ok:false,error:{code:'CART_CONFLICT',
        current_cart:{version:2,items:[{dish_id:'D0001',quantity:3}]}}})
    } finally {
      editor.release(true)
      if (queued) await queued
      waiter.release(true)
    }
    expect(await repo.getCart(user.userId)).toEqual({userId:user.userId,version:2,lines:[{dishId:'D0001',quantity:3}]})
    expect(await service.addToCart(user,{...remove,expected_version:2})).toMatchObject({ok:true,value:{version:3,items:[]}})
  })
},20000)

test('a blocked positive edit reads restrictions committed while it waited for the profile', async () => {
  await isolated(async pool=>{
    await seed(pool)
    const profile = {
      userId:'blocked-edit', profileVersion:1, diet:'veg' as const, allergens:[], unrecognizedAllergens:[],
      city:'Bengaluru', budget:500, address:{source:'city_centroid' as const, label:'Fixture',lat:13,lng:77.6},
    }
    await pool.query('INSERT INTO tg_users(id,profile) VALUES ($1,$2::jsonb)',[profile.userId,JSON.stringify(profile)])
    const repo = postgresRepo(pool)
    const editor = await pool.connect()
    const writer = await pool.connect().catch(error => {
      editor.release()
      throw error
    })
    let queued:Promise<{result:unknown} | {error:unknown}> | undefined
    try {
      await editor.query('BEGIN')
      const changed = {...profile,profileVersion:2,allergens:['peanut']}
      await editor.query('UPDATE tg_users SET profile=$2::jsonb WHERE id=$1',[profile.userId,JSON.stringify(changed)])
      const pid = (await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      // The test owns the checked-out writer and releases it in finally.
      const service = createCommerceService(postgresRepo({
        query:pool.query.bind(pool),
        async connect(){return {query:writer.query.bind(writer),release(){}}},
      }))
      // Observe failures immediately, including while waiting for database evidence.
      queued = service.addToCart(profile,{dish_id:'D0010'}).then(result=>({result}),error=>({error}))
      await expect.poll(async () => {
        const {rows} = await editor.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked',[pid])
        return rows[0].blocked
      },{timeout:3000,interval:25}).toBe(true)
      await editor.query('COMMIT')
      const outcome = await queued
      if ('error' in outcome) throw outcome.error
      expect(outcome.result).toMatchObject({ok:false,error:{code:'ALLERGEN_CONFLICT'}})
      expect(await repo.getCart(profile.userId)).toEqual({userId:profile.userId,lines:[],version:0})
    } finally {
      editor.release(true)
      if (queued) await queued
      writer.release(true)
    }
  })
},20000)
