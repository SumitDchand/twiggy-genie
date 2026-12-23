/**
 * Postgres implementation of the S2 checkout ports (Claude-owned S2 module; contract s2-draft-2).
 * Tables: ./schema.sql (applied after Codex's src/db/schema.sql). Staged as `checkoutRuntime` in Codex's
 * src/server/runtime.ts; the public /mcp route does not use it yet (S2 gate).
 *
 * S1 and S2 work in a checkout transaction share ONE connection: the S1 TxRepo for that connection is injected
 * (`txRepoOf`), normally Codex's exported `transactionRepo` from src/db/postgres.ts.
 *
 * Every conditional write returns whether exactly one row changed; inserts throw on invariant violations
 * (duplicate ID, broken owner link, second order for a confirmation). Record locks are FOR UPDATE; the catalog
 * lock (CX-14) is FOR SHARE on the restaurant row, then dish rows by ascending id, held to commit.
 */
import type { CommerceRepo, TxRepo } from "../domain/types.ts";
import type {
  ChallengeRecord, CheckoutRepo, CheckoutTxRepo, ConfirmationLine, ConfirmationRecord, DeliverySnapshot, OrderItem,
  OrderRecord, ReconfirmReason,
} from "../domain/checkout-types.ts";
import { inTransaction } from "../db/transaction.ts";
import type { Database, Query } from "../db/transaction.ts";

type S2Ports = Omit<CheckoutTxRepo, keyof TxRepo>;

interface ConfirmationRow {
  id: string; user_id: string; cart_version: number; profile_version: number; restaurant_id: string;
  lines: ConfirmationLine[]; total: number; max_total: string | number | null; created_at: Date; expires_at: Date; used_at: Date | null;
}
interface ChallengeRow { id: string; confirmation_id: string; user_id: string; reasons: ReconfirmReason[]; created_at: Date; expires_at: Date; used_at: Date | null }
interface OrderRow {
  id: string; user_id: string; confirmation_id: string; restaurant_id: string; restaurant_name: string; items: OrderItem[];
  total: number; delivery: DeliverySnapshot; prep_minutes: number; travel_minutes: number; eta_minutes: number;
  placed_at: Date; cancelled_at: Date | null;
}

const conf = (r: ConfirmationRow): ConfirmationRecord => ({
  id: r.id, userId: r.user_id, cartVersion: r.cart_version, profileVersion: r.profile_version, restaurantId: r.restaurant_id,
  lines: r.lines, total: r.total, maxTotal: r.max_total === null ? null : Number(r.max_total),
  createdAt: new Date(r.created_at), expiresAt: new Date(r.expires_at), usedAt: r.used_at && new Date(r.used_at),
});
const chal = (r: ChallengeRow): ChallengeRecord => ({
  id: r.id, confirmationId: r.confirmation_id, userId: r.user_id, reasons: r.reasons,
  createdAt: new Date(r.created_at), expiresAt: new Date(r.expires_at), usedAt: r.used_at && new Date(r.used_at),
});
const order = (r: OrderRow): OrderRecord => ({
  id: r.id, userId: r.user_id, confirmationId: r.confirmation_id, restaurantId: r.restaurant_id, restaurantName: r.restaurant_name,
  items: r.items, total: r.total, delivery: r.delivery, prepMinutes: r.prep_minutes, travelMinutes: r.travel_minutes,
  etaMinutes: r.eta_minutes, placedAt: new Date(r.placed_at), cancelledAt: r.cancelled_at && new Date(r.cancelled_at),
});

const C_COLS = "id,user_id,cart_version,profile_version,restaurant_id,lines,total,max_total,created_at,expires_at,used_at";
const H_COLS = "id,confirmation_id,user_id,reasons,created_at,expires_at,used_at";
const O_COLS = "id,user_id,confirmation_id,restaurant_id,restaurant_name,items,total,delivery,prep_minutes,travel_minutes,eta_minutes,placed_at,cancelled_at";

export function checkoutPorts(db: Query): S2Ports {
  const one = async (sql: string, values: unknown[]) => (await db.query(sql, values)).rowCount === 1;
  return {
    async insertConfirmation(c) {
      await db.query(`INSERT INTO tg_confirmations (${C_COLS}) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11)`,
        [c.id, c.userId, c.cartVersion, c.profileVersion, c.restaurantId, JSON.stringify(c.lines), c.total, c.maxTotal, c.createdAt, c.expiresAt, c.usedAt]);
    },
    async lockConfirmation(id) {
      const { rows } = await db.query<ConfirmationRow & Record<string, unknown>>(`SELECT ${C_COLS} FROM tg_confirmations WHERE id = $1 FOR UPDATE`, [id]);
      return rows[0] ? conf(rows[0]) : null;
    },
    markConfirmationUsed: (id, at) => one("UPDATE tg_confirmations SET used_at = $2 WHERE id = $1 AND used_at IS NULL", [id, at]),
    async insertChallenge(c) {
      await db.query(`INSERT INTO tg_challenges (${H_COLS}) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)`,
        [c.id, c.confirmationId, c.userId, JSON.stringify(c.reasons), c.createdAt, c.expiresAt, c.usedAt]);
    },
    async lockChallenge(id) {
      const { rows } = await db.query<ChallengeRow & Record<string, unknown>>(`SELECT ${H_COLS} FROM tg_challenges WHERE id = $1 FOR UPDATE`, [id]);
      return rows[0] ? chal(rows[0]) : null;
    },
    async lockOpenChallenge(confirmationId, now) {
      const { rows } = await db.query<ChallengeRow & Record<string, unknown>>(
        `SELECT ${H_COLS} FROM tg_challenges WHERE confirmation_id = $1 AND used_at IS NULL AND expires_at > $2
         ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`, [confirmationId, now]);
      return rows[0] ? chal(rows[0]) : null;
    },
    markChallengeUsed: (id, at) => one("UPDATE tg_challenges SET used_at = $2 WHERE id = $1 AND used_at IS NULL", [id, at]),
    async insertOrder(o) {
      await db.query(`INSERT INTO tg_orders (${O_COLS}) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9,$10,$11,$12,$13)`,
        [o.id, o.userId, o.confirmationId, o.restaurantId, o.restaurantName, JSON.stringify(o.items), o.total, JSON.stringify(o.delivery),
          o.prepMinutes, o.travelMinutes, o.etaMinutes, o.placedAt, o.cancelledAt]);
    },
    async lockCatalog(restaurantId, dishIds) {
      await db.query("SELECT id FROM tg_restaurants WHERE id = $1 FOR SHARE", [restaurantId]);
      const ids = [...new Set(dishIds)].sort();
      if (ids.length) await db.query("SELECT id FROM tg_dishes WHERE id = ANY($1::text[]) ORDER BY id FOR SHARE", [ids]);
    },
    async lockOrder(id) {
      const { rows } = await db.query<OrderRow & Record<string, unknown>>(`SELECT ${O_COLS} FROM tg_orders WHERE id = $1 FOR UPDATE`, [id]);
      return rows[0] ? order(rows[0]) : null;
    },
    markOrderCancelled: (id, at) => one("UPDATE tg_orders SET cancelled_at = $2 WHERE id = $1 AND cancelled_at IS NULL", [id, at]),
  };
}

/** CheckoutRepo over Postgres: Codex's S1 repo for reads and cart writes, S2 ports on the same transaction connection. */
export function postgresCheckoutRepo(pool: Database, s1: CommerceRepo, txRepoOf: (db: Query) => TxRepo | Promise<TxRepo>): CheckoutRepo {
  return {
    ...s1,
    transaction: (fn) => inTransaction(pool, async (db) => fn({ ...(await txRepoOf(db)), ...checkoutPorts(db) })),
    async getOrder(id) {
      const { rows } = await pool.query<OrderRow & Record<string, unknown>>(`SELECT ${O_COLS} FROM tg_orders WHERE id = $1`, [id]);
      return rows[0] ? order(rows[0]) : null;
    },
  };
}
