// R59: read-only PostgreSQL access for the Orders page (src/domain/orders.ts). Only the given user's rows are read.
// The group link of an order is the host's link created before placement and closed within two minutes after it
// (placing an order closes the open link). A database without src/db/groups.sql (42P01) lists every order as
// personal, and one without tg_group_members lists only the friends who added a dish.
import type {OrderRecord} from '../domain/checkout-types.ts'
import type {GroupRecords} from '../domain/orders.ts'
import type {Database} from './transaction.ts'

type Row = {
  id:string, user_id:string, confirmation_id:string, restaurant_id:string, restaurant_name:string, items:OrderRecord['items'], total:number,
  delivery:OrderRecord['delivery'], prep_minutes:number, travel_minutes:number, eta_minutes:number, placed_at:Date, cancelled_at:Date|null,
  group_digest?:string|null,
}
const COLS = 'o.id,o.user_id,o.confirmation_id,o.restaurant_id,o.restaurant_name,o.items,o.total,o.delivery,o.prep_minutes,o.travel_minutes,o.eta_minutes,o.placed_at,o.cancelled_at'
export const ORDERS_LIMIT = 50
const missing = (e:unknown, code = '42P01') => (e as {code?:unknown})?.code === code

export type StoredOrder = {record:OrderRecord, group:GroupRecords|null}

export function postgresOrders(db:Database) {
  return {
    async list(userId:string):Promise<StoredOrder[]> {
      let rows:Row[]
      try {
        rows = (await db.query<Row>(`SELECT ${COLS}, g.token_digest AS group_digest FROM tg_orders o
          LEFT JOIN LATERAL (SELECT token_digest FROM tg_groups g WHERE g.host_user_id = o.user_id AND g.created_at <= o.placed_at
            AND g.closed_at BETWEEN o.placed_at AND o.placed_at + interval '2 minutes' ORDER BY g.closed_at LIMIT 1) g ON true
          WHERE o.user_id = $1 ORDER BY o.placed_at DESC, o.id LIMIT ${ORDERS_LIMIT}`, [userId])).rows
      } catch (e) {
        if (!missing(e)) throw e
        rows = (await db.query<Row>(`SELECT ${COLS} FROM tg_orders o WHERE o.user_id = $1 ORDER BY o.placed_at DESC, o.id LIMIT ${ORDERS_LIMIT}`, [userId])).rows
      }
      const digests = [...new Set(rows.map(r => r.group_digest).filter((d):d is string => !!d))]
      const groups = new Map<string, GroupRecords>(digests.map(d => [d, {members:[], items:[]}]))
      if (digests.length) {
        const items = await db.query<{digest:string, userId:string, displayName:string, dishId:string, quantity:number}>(
          `SELECT token_digest AS digest,user_id AS "userId",display_name AS "displayName",dish_id AS "dishId",quantity FROM tg_group_items
            WHERE token_digest = ANY($1::text[]) ORDER BY dish_id,user_id`, [digests])
        for (const i of items.rows) (groups.get(i.digest)!.items as GroupRecords['items'][number][]).push(i)
        try {
          const members = await db.query<{digest:string, userId:string, displayName:string}>(
            `SELECT token_digest AS digest,user_id AS "userId",display_name AS "displayName" FROM tg_group_members
              WHERE token_digest = ANY($1::text[]) ORDER BY joined_at,user_id`, [digests])
          for (const m of members.rows) (groups.get(m.digest)!.members as GroupRecords['members'][number][]).push(m)
        } catch (e) { if (!missing(e)) throw e }
      }
      return rows.map(r => ({
        record:{id:r.id, userId:r.user_id, confirmationId:r.confirmation_id, restaurantId:r.restaurant_id, restaurantName:r.restaurant_name,
          items:r.items, total:r.total, delivery:r.delivery, prepMinutes:r.prep_minutes, travelMinutes:r.travel_minutes, etaMinutes:r.eta_minutes,
          placedAt:new Date(r.placed_at), cancelledAt:r.cancelled_at && new Date(r.cancelled_at)},
        group:r.group_digest ? groups.get(r.group_digest)! : null,
      }))
    },
  }
}
