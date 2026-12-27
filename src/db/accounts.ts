import type {AccountStore,Login} from '../auth/accounts.ts'
import type {EvalSession} from '../auth/eval.ts'
import type {UserContext} from '../domain/types.ts'
import {inTransaction,type Database,type Query} from './transaction.ts'

async function session(db:Query,s:EvalSession) {
  const result=await db.query(`
    INSERT INTO tg_sessions (digest,user_id,expires_at)
    SELECT $1,user_id,$3 FROM tg_web_accounts WHERE user_id=$2`,[s.digest,s.userId,s.expiresAt])
  if (result.rowCount!==1) throw Error('Unknown web account')
}

export function postgresAccounts(db:Database):AccountStore {
  return {
    async create(login,user,s) {
      if (login.userId!==user.userId || s.userId!==user.userId) throw Error('Owner mismatch')
      try {
        await inTransaction(db,async tx=>{
          await tx.query('INSERT INTO tg_users (id,profile) VALUES ($1,$2::jsonb)',[user.userId,JSON.stringify(user)])
          await tx.query('INSERT INTO tg_web_accounts (user_id,username,salt,verifier) VALUES ($1,$2,$3,$4)',
            [login.userId,login.username,login.salt,login.verifier])
          await session(tx,s)
        })
        return true
      } catch (e) {
        const err=e as {code?:string,constraint?:string}
        if (err?.code==='23505' && err.constraint==='tg_web_username') return false
        throw e
      }
    },
    async find(name) {
      const {rows}=await db.query<Login & Record<string,unknown>>(
        'SELECT user_id AS "userId",username,salt,verifier FROM tg_web_accounts WHERE username=$1',[name])
      return rows[0]??null
    },
    start:s=>session(db,s),
    async current(hash) {
      // Joining the web account excludes eval-only identities even if a cookie is forged from an eval token.
      const {rows}=await db.query<{profile:UserContext,expiresAt:Date,username:string}>(`
        SELECT u.profile,s.expires_at AS "expiresAt",a.username FROM tg_sessions s
        JOIN tg_web_accounts a ON a.user_id=s.user_id JOIN tg_users u ON u.id=a.user_id
        WHERE s.digest=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,[hash])
      return rows[0]??null
    },
    update(hash,user,expected) {
      if (user.profileVersion!==expected+1) throw Error('Bad revision')
      return inTransaction(db,async tx=>{
        // Use the same profile lock as a positive cart edit. Check expiry after both lock waits.
        const owner=await tx.query('SELECT id FROM tg_users WHERE id=$1 FOR UPDATE',[user.userId])
        if (!owner.rowCount) return false
        const s=await tx.query(`SELECT s.digest FROM tg_sessions s
          JOIN tg_web_accounts a ON a.user_id=s.user_id
          WHERE s.digest=$1 AND s.user_id=$2 AND s.revoked_at IS NULL FOR UPDATE OF s`,[hash,user.userId])
        if (!s.rowCount) return false
        const result=await tx.query(`UPDATE tg_users SET profile=$3::jsonb
          WHERE id=$1 AND (profile->>'profileVersion')::integer=$2
          AND EXISTS (SELECT 1 FROM tg_sessions WHERE digest=$4 AND user_id=$1
            AND revoked_at IS NULL AND expires_at>clock_timestamp())`,
        [user.userId,expected,JSON.stringify(user),hash])
        return result.rowCount===1
      })
    },
    async revoke(hash) {
      await db.query(`UPDATE tg_sessions s SET revoked_at=clock_timestamp() FROM tg_web_accounts a
        WHERE s.digest=$1 AND s.user_id=a.user_id AND s.revoked_at IS NULL`,[hash])
    },
  }
}
