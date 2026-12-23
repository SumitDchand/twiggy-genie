import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inTransaction, type Client } from '../../src/db/transaction.ts'

for (const bad of ['none','BEGIN','work','COMMIT','ROLLBACK']) {
  test('transaction ownership and cleanup, fault at ' + bad, async () => {
    const events:string[] = []
    const client:Client = {
      async query(sql) {
        events.push(sql)
        if (sql===bad || (sql==='work' && bad==='ROLLBACK')) throw Error(sql)
        return {rows:[],rowCount:0}
      },
      release(discard) { events.push(discard?'discard':'release') },
    }
    const result = inTransaction({async connect(){events.push('connect'); return client}},async tx=>{
      assert.equal(tx,client)
      await tx.query('work')
      return 42
    })
    if (bad==='none') assert.equal(await result,42)
    else await assert.rejects(result,{message:bad==='ROLLBACK'?'work':bad})
    const expected:Record<string,string[]> = {
      none:['work','COMMIT','release'], BEGIN:['discard'], work:['work','ROLLBACK','release'],
      COMMIT:['work','COMMIT','discard'], ROLLBACK:['work','ROLLBACK','discard'],
    }
    assert.deepEqual(events,['connect','BEGIN',...expected[bad]])
  })
}

test('a server ROLLBACK result for COMMIT cannot report a successful write', async () => {
  const calls:string[] = []
  const client: Client = {
    async query(sql) {
      calls.push(sql)
      return {command:sql==='COMMIT'?'ROLLBACK':sql,rows:[],rowCount:null}
    },
    release(discard) { calls.push(discard?'discard':'release') },
  }
  await assert.rejects(inTransaction({async connect(){return client}},async()=>42),/commit/i)
  assert.deepEqual(calls,['BEGIN','COMMIT','discard'])
})
