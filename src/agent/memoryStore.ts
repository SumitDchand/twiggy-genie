// R32 (G2): preference memory that outlives one signed-in session. A new session for the same account starts with
// the saved likes, dislikes, spice level, order-history opt-in and recent order ids. Restrictions are never stored
// here: diet and allergens come only from the saved profile, and chat-only restrictions stay in their conversation.
// Rows are keyed by account; callers pass the session digest and PostgreSQL resolves its live owner.
import {tastes,type Tastes} from './preferences.ts'
import type {Database} from '../db/transaction.ts'

export type Memory = {tastes:Tastes,useHistory:boolean,recentOrders:string[]}
export interface MemoryStore {
  load(sessionKey:string):Promise<Memory|undefined>
  save(sessionKey:string,memory:Memory):Promise<void>
}

const word = (v:unknown):v is string => typeof v==='string' && v.length<=40 && /^[\p{L}\p{N}][\p{L}\p{N} '’-]*$/u.test(v)
const orderId = (v:unknown):v is string => typeof v==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(v)

/** Plain JSON for storage. Sets become arrays; sizes are bounded. */
export function encodeMemory(m:Memory):string {
  const t = m.tastes
  return JSON.stringify({
    tastes:{...(t.like!==undefined?{like:t.like}:{}),...(t.also?.length?{also:t.also.slice(0,5)}:{}),
      dislikes:[...t.dislikes].slice(0,20),...(t.spice?{spice:t.spice}:{})},
    useHistory:m.useHistory, recentOrders:m.recentOrders.slice(-5),
  })
}

/** Malformed or oversized stored memory reads as absent (a fresh start), never as a partial preference. */
export function decodeMemory(json:unknown):Memory|undefined {
  try {
    const v = (typeof json==='string' ? JSON.parse(json) : json) as Record<string,unknown>|null
    if (!v || typeof v!=='object' || Array.isArray(v) || typeof v.useHistory!=='boolean') return undefined
    const t = v.tastes as Record<string,unknown>|null
    const recent = v.recentOrders
    if (!t || typeof t!=='object' || !Array.isArray(t.dislikes) || t.dislikes.length>20 || !t.dislikes.every(word)) return undefined
    if (t.like!==undefined && !word(t.like)) return undefined
    if (t.also!==undefined && (!Array.isArray(t.also) || t.also.length>5 || !t.also.every(word))) return undefined
    if (t.spice!==undefined && t.spice!=='mild' && t.spice!=='spicy') return undefined
    if (!Array.isArray(recent) || recent.length>5 || !recent.every(orderId)) return undefined
    const out:Tastes = {...tastes(), dislikes:new Set(t.dislikes as string[])}
    if (t.like!==undefined) out.like = t.like as string
    if (t.also!==undefined) out.also = [...t.also as string[]]
    if (t.spice!==undefined) out.spice = t.spice as 'mild'|'spicy'
    // Order ids are kept only while the opt-in is on, matching the in-chat rule.
    return {tastes:out, useHistory:v.useHistory, recentOrders:v.useHistory ? [...recent as string[]] : []}
  } catch { return undefined }
}

export function memoryPreferenceStore():MemoryStore {
  const rows = new Map<string,string>()
  return {
    async load(key) { return decodeMemory(rows.get(key)) },
    async save(key, m) { rows.set(key, encodeMemory(m)) },
  }
}

export function postgresPreferenceStore(db:Database):MemoryStore {
  return {
    async load(key) {
      const {rows} = await db.query(`SELECT p.memory FROM tg_preferences p JOIN tg_sessions s ON s.user_id=p.user_id
        WHERE s.digest=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`, [key])
      return rows[0] ? decodeMemory((rows[0] as {memory:unknown}).memory) : undefined
    },
    async save(key, m) {
      await db.query(`INSERT INTO tg_preferences AS p (user_id, memory)
        SELECT s.user_id, $2::jsonb FROM tg_sessions s
        WHERE s.digest=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
        ON CONFLICT (user_id) DO UPDATE SET memory=EXCLUDED.memory, updated_at=clock_timestamp()`, [key, encodeMemory(m)])
    },
  }
}
