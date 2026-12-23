import {Buffer} from 'node:buffer'
// Conversation storage for /api/chat. Serverless instances share no memory, so production keeps each signed-in
// session's conversation in PostgreSQL (src/db/chat.sql); tests and single-process runs can use memory. Both
// implementations have the same contract and round-trip state through the same codec:
//   load   returns the live row (expired rows read as absent).
//   write  is compare-and-set: expected=null creates (or replaces an expired, idle row); expected=v updates only
//          version v, and with idle=true only when no unexpired lease is held. It returns the new version, null on
//          a conflict, or 'full' when the live-row cap is reached.
//   sweep  deletes expired idle rows (and, in PostgreSQL, rows of revoked or expired sessions).
import {newConversation,type Conversation} from './genie.ts'
import type {Database} from '../db/transaction.ts'

export type ChatRow = {state:Conversation,cursor:string,profileVersion:number,expires:number,busyUntil:number|null,version:number}
export type ChatNext = Omit<ChatRow,'version'>
export interface ChatStore {
  load(key:string,now:number):Promise<ChatRow|undefined>
  write(key:string,expected:number|null,next:ChatNext,opts:{now:number,idle:boolean}):Promise<number|null|'full'>
  sweep(now:number):Promise<void>
}

const MAX_STATE_BYTES = 262144

/** Sets become tagged arrays. Unknown or malformed stored state decodes to a fresh conversation (fail closed:
 *  no approval survives a decode failure). */
export function encodeState(state:Conversation):string {
  const json = JSON.stringify(state, (_key, value) => value instanceof Set ? {$set:[...value]} : value)
  if (Buffer.byteLength(json) > MAX_STATE_BYTES) throw Error('conversation too large')
  return json
}
export function decodeState(json:unknown):Conversation {
  try {
    const raw = typeof json === 'string' ? json : JSON.stringify(json)
    const value = JSON.parse(raw, (_key, v) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && Array.isArray(v.$set) ? new Set(v.$set) : v)
    const fresh = newConversation()
    if (!value || typeof value !== 'object' || !Array.isArray(value.history) || !Array.isArray(value.choices) ||
        !(value.limits?.allergens instanceof Set) || !(value.limits?.diets instanceof Set) || !(value.tastes?.dislikes instanceof Set)) return fresh
    return {...fresh, ...value}
  } catch { return newConversation() }
}

export function memoryChatStore(cap = 500):ChatStore {
  const rows = new Map<string, Omit<ChatRow,'state'>&{json:string}>()
  return {
    async load(key, now) {
      const r = rows.get(key)
      if (!r || r.expires <= now) return undefined
      const {json, ...rest} = r
      return {...rest, state:decodeState(json)}
    },
    async write(key, expected, next, {now, idle}) {
      // Check and set in one synchronous step: JavaScript runs it without interleaving.
      const r = rows.get(key)
      if (expected === null) {
        if (r && (r.expires > now || (r.busyUntil !== null && r.busyUntil > now))) return null
        if (!r && [...rows.values()].filter(x => x.expires > now).length >= cap) return 'full'
      } else if (!r || r.version !== expected || (idle && r.busyUntil !== null && r.busyUntil > now)) return null
      const version = (r?.version ?? 0) + 1
      const {state, ...rest} = next
      rows.set(key, {...rest, json:encodeState(state), version})
      return version
    },
    async sweep(now) {
      for (const [key, r] of rows) if (r.expires <= now && (r.busyUntil === null || r.busyUntil <= now)) rows.delete(key)
    },
  }
}

export function postgresChatStore(db:Database, {cap = 5000, sweepEveryMs = 60000} = {}):ChatStore {
  let lastSweep = -Infinity
  const columns = 'version, cursor, profile_version, expires_ms, busy_until_ms, state'
  return {
    async load(key, now) {
      const {rows} = await db.query(`SELECT ${columns} FROM tg_chat_sessions WHERE session_digest=$1 AND expires_ms>$2`, [key, now])
      const r = rows[0] as {version:string, cursor:string, profile_version:number, expires_ms:string, busy_until_ms:string|null, state:unknown}|undefined
      if (!r) return undefined
      return {version:Number(r.version), cursor:r.cursor, profileVersion:r.profile_version, expires:Number(r.expires_ms),
        busyUntil:r.busy_until_ms === null ? null : Number(r.busy_until_ms), state:decodeState(r.state)}
    },
    async write(key, expected, next, {now, idle}) {
      const values = [key, next.cursor, next.profileVersion, next.expires, next.busyUntil, encodeState(next.state), now]
      if (expected === null) {
        const {rows:count} = await db.query('SELECT count(*)::int AS n FROM tg_chat_sessions WHERE expires_ms>$1', [now])
        if ((count[0] as {n:number}).n >= cap) return 'full'
        const {rows} = await db.query(`INSERT INTO tg_chat_sessions AS c (session_digest, version, cursor, profile_version, expires_ms, busy_until_ms, state)
          VALUES ($1, 1, $2, $3, $4, $5, $6::jsonb)
          ON CONFLICT (session_digest) DO UPDATE SET version=c.version+1, cursor=EXCLUDED.cursor,
            profile_version=EXCLUDED.profile_version, expires_ms=EXCLUDED.expires_ms, busy_until_ms=EXCLUDED.busy_until_ms,
            state=EXCLUDED.state, updated_at=clock_timestamp()
          WHERE c.expires_ms<=$7 AND (c.busy_until_ms IS NULL OR c.busy_until_ms<=$7)
          RETURNING version`, values)
        return rows[0] ? Number((rows[0] as {version:string}).version) : null
      }
      const {rows} = await db.query(`UPDATE tg_chat_sessions SET version=version+1, cursor=$2, profile_version=$3,
          expires_ms=$4, busy_until_ms=$5, state=$6::jsonb, updated_at=clock_timestamp()
        WHERE session_digest=$1 AND version=$8 ${idle ? 'AND (busy_until_ms IS NULL OR busy_until_ms<=$7)' : 'AND $7::bigint IS NOT NULL'}
        RETURNING version`, [...values, expected])
      return rows[0] ? Number((rows[0] as {version:string}).version) : null
    },
    async sweep(now) {
      if (now - lastSweep < sweepEveryMs) return
      lastSweep = now
      await db.query(`DELETE FROM tg_chat_sessions c WHERE (c.expires_ms<=$1 AND (c.busy_until_ms IS NULL OR c.busy_until_ms<=$1))
        OR EXISTS (SELECT 1 FROM tg_sessions s WHERE s.digest=c.session_digest
          AND (s.revoked_at IS NOT NULL OR s.expires_at<=clock_timestamp()) AND (c.busy_until_ms IS NULL OR c.busy_until_ms<=$1))`, [now])
    },
  }
}
