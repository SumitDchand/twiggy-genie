// R42 (bonus X3): PostgreSQL storage for group-order links (src/db/groups.sql). Digest-keyed; no raw tokens.
import type {GroupRecord, GroupRepo} from '../domain/group.ts'
import {inTransaction, type Database} from './transaction.ts'

type Row = {digest:string, host:string, restaurant:string, expires:Date, closed:Date|null}
const record = (r:Row):GroupRecord => ({digest:r.digest, hostUserId:r.host, restaurantId:r.restaurant, expiresAt:r.expires, closedAt:r.closed})

/**
 * R59: the host's open group link (not closed, not expired): its restaurant and closing time, or null. A database
 * without the group tables has no group (42P01 → null); any other failure throws, so callers say so instead of guessing.
 */
export function activeGroupOf(db:Database) {
  return async (hostUserId:string):Promise<{restaurantId:string, expiresAt:Date}|null> => {
    try {
      const {rows} = await db.query<{restaurant_id:string, expires_at:Date}>(
        'SELECT restaurant_id, expires_at FROM tg_groups WHERE host_user_id = $1 AND closed_at IS NULL AND expires_at > clock_timestamp() ORDER BY created_at DESC LIMIT 1', [hostUserId])
      return rows[0] ? {restaurantId:rows[0].restaurant_id, expiresAt:rows[0].expires_at} : null
    } catch (e) {
      if ((e as {code?:unknown}).code === '42P01') return null
      throw e
    }
  }
}

export function postgresGroups(db:Database):GroupRepo {
  return {
    async open(g) {
      await inTransaction(db, async tx => {
        await tx.query('UPDATE tg_groups SET closed_at=clock_timestamp() WHERE host_user_id=$1 AND closed_at IS NULL', [g.hostUserId])
        await tx.query('INSERT INTO tg_groups (token_digest,host_user_id,restaurant_id,expires_at) VALUES ($1,$2,$3,$4)',
          [g.digest, g.hostUserId, g.restaurantId, g.expiresAt])
      })
    },
    async get(digest) {
      const {rows} = await db.query<Row>(`SELECT token_digest AS digest,host_user_id AS host,restaurant_id AS restaurant,
        expires_at AS expires,closed_at AS closed FROM tg_groups WHERE token_digest=$1`, [digest])
      return rows[0] ? record(rows[0]) : null
    },
    async close(host, at) {
      await db.query('UPDATE tg_groups SET closed_at=$2 WHERE host_user_id=$1 AND closed_at IS NULL', [host, at])
    },
    async items(digest) {
      const {rows} = await db.query<{userId:string, displayName:string, dishId:string, quantity:number}>(
        `SELECT user_id AS "userId",display_name AS "displayName",dish_id AS "dishId",quantity FROM tg_group_items
          WHERE token_digest=$1 ORDER BY dish_id,user_id`, [digest])
      return rows
    },
    async change(digest, item, delta) {
      if (delta > 0) {
        await db.query(`INSERT INTO tg_group_items (token_digest,user_id,display_name,dish_id,quantity) VALUES ($1,$2,$3,$4,1)
          ON CONFLICT (token_digest,user_id,dish_id) DO UPDATE SET quantity=LEAST(10,tg_group_items.quantity+1),display_name=EXCLUDED.display_name`,
          [digest, item.userId, item.displayName, item.dishId])
        return
      }
      // Decrease by one: a row at 1 is deleted (the table never holds 0).
      const keys = [digest, item.userId, item.dishId]
      const less = await db.query('UPDATE tg_group_items SET quantity=quantity-1 WHERE token_digest=$1 AND user_id=$2 AND dish_id=$3 AND quantity>1', keys)
      if (!less.rowCount) await db.query('DELETE FROM tg_group_items WHERE token_digest=$1 AND user_id=$2 AND dish_id=$3', keys)
    },
    // R58: an older database without tg_group_members (42P01, undefined table) lists no members and records no joins.
    async members(digest) {
      try {
        const {rows} = await db.query<{userId:string, displayName:string}>(`SELECT user_id AS "userId",display_name AS "displayName"
          FROM tg_group_members WHERE token_digest=$1 ORDER BY joined_at,user_id`, [digest])
        return rows
      } catch (e) { if (missing(e)) return []; throw e }
    },
    async join(digest, member) {
      try {
        await db.query(`INSERT INTO tg_group_members (token_digest,user_id,display_name) VALUES ($1,$2,$3)
          ON CONFLICT (token_digest,user_id) DO UPDATE SET display_name=EXCLUDED.display_name`, [digest, member.userId, member.displayName])
      } catch (e) { if (!missing(e)) throw e }
    },
    // R58: without tg_group_state, no baseline is known (cancel removes only friends' recorded portions).
    async baseline(digest) {
      try {
        const {rows} = await db.query<{baseline:Record<string, number>}>('SELECT baseline FROM tg_group_state WHERE token_digest=$1', [digest])
        return rows[0]?.baseline ?? null
      } catch (e) { if (missing(e)) return null; throw e }
    },
    async setBaseline(digest, baseline) {
      try {
        await db.query(`INSERT INTO tg_group_state (token_digest,baseline) VALUES ($1,$2::jsonb)
          ON CONFLICT (token_digest) DO UPDATE SET baseline=EXCLUDED.baseline`, [digest, JSON.stringify(baseline)])
      } catch (e) { if (!missing(e)) throw e }
    },
    async cancel(digest, at) {
      await inTransaction(db, async tx => {
        await tx.query('UPDATE tg_groups SET closed_at=COALESCE(closed_at,$2) WHERE token_digest=$1', [digest, at])
        await tx.query('SAVEPOINT state')
        try {
          await tx.query(`INSERT INTO tg_group_state (token_digest,cancelled_at) VALUES ($1,$2)
            ON CONFLICT (token_digest) DO UPDATE SET cancelled_at=COALESCE(tg_group_state.cancelled_at,EXCLUDED.cancelled_at)`, [digest, at])
        } catch (e) { if (!missing(e)) throw e; await tx.query('ROLLBACK TO SAVEPOINT state') }
      })
    },
    async cancelledAt(digest) {
      try {
        const {rows} = await db.query<{at:Date|null}>('SELECT cancelled_at AS at FROM tg_group_state WHERE token_digest=$1', [digest])
        return rows[0]?.at ?? null
      } catch (e) { if (missing(e)) return null; throw e }
    },
    async clearItems(digest) {
      await db.query('DELETE FROM tg_group_items WHERE token_digest=$1', [digest])
    },
  }
}
const missing = (e:unknown) => (e as {code?:unknown})?.code === '42P01'

/**
 * R60: a one-query fingerprint of everything a group view shows that others can change: the host's cart version (every
 * add, remove or quantity change bumps it), who has joined, the attributed portions, and whether the link is still
 * open. The live stream (src/server/groupStream.ts) re-reads the full view only when this changes. null: no such link.
 */
export function groupStampOf(db:Database) {
  return async (digest:string):Promise<string|null> => {
    const {rows} = await db.query<{stamp:string}>(
      `SELECT concat_ws(':',
         (SELECT c.version FROM tg_carts c WHERE c.user_id = g.host_user_id),
         (SELECT count(*) FROM tg_group_members m WHERE m.token_digest = g.token_digest),
         (SELECT count(*) || '/' || coalesce(sum(i.quantity), 0) FROM tg_group_items i WHERE i.token_digest = g.token_digest),
         CASE WHEN g.closed_at IS NOT NULL OR g.expires_at <= clock_timestamp() THEN 'closed' ELSE 'open' END) AS stamp
       FROM tg_groups g WHERE g.token_digest = $1`, [digest])
    return rows[0]?.stamp ?? null
  }
}
