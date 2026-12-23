import type { EvalStore } from '../auth/eval.ts'
import type { CartLine, CommerceReads, CommerceRepo, Dish, Restaurant, TxRepo, UserContext } from '../domain/types.ts'
import { inTransaction, type Database, type Query } from './transaction.ts'

// Catalog documents retain the v1 data verbatim. Indexed keys and FKs are relational.
function reads(db: Query): CommerceReads {
  return {
    async listRestaurants({city,cuisine}) {
      const result = await db.query<{data:Restaurant}>(`
        SELECT data FROM tg_restaurants
        WHERE ($1::text IS NULL OR data->>'city' = $1)
          AND ($2::text IS NULL OR data->>'cuisine' = $2) ORDER BY id`, [city ?? null,cuisine ?? null])
      return result.rows.map(r => r.data)
    },
    async getRestaurant(id) {
      const {rows} = await db.query<{data:Restaurant}>('SELECT data FROM tg_restaurants WHERE id = $1',[id])
      return rows[0]?.data ?? null
    },
    async getDishes(id) {
      const {rows} = await db.query<{data:Dish}>('SELECT data FROM tg_dishes WHERE restaurant_id = $1 ORDER BY id',[id])
      return rows.map(r => r.data)
    },
    async getDish(id) {
      const {rows} = await db.query<{data:Dish}>('SELECT data FROM tg_dishes WHERE id = $1',[id])
      return rows[0]?.data ?? null
    },
    async getCart(userId) {
      // One snapshot for both version and lines, including the empty cart.
      const {rows} = await db.query<{version:number, lines:CartLine[]}>(`
        SELECT c.version, COALESCE((
          SELECT jsonb_agg(jsonb_build_object('dishId', l.dish_id, 'quantity', l.quantity) ORDER BY l.dish_id)
          FROM tg_lines l WHERE l.user_id = c.user_id
        ), '[]'::jsonb) AS lines FROM tg_carts c WHERE c.user_id = $1`,[userId])
      return {userId, version:rows[0]?.version ?? 0, lines:rows[0]?.lines ?? []}
    },
  }
}

// Bind to the caller's transaction connection. Only its owner commits or releases it.
export function transactionRepo(db: Query): TxRepo {
  const reader = reads(db)
  async function lockCart(userId:string) {
    await db.query('INSERT INTO tg_carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING',[userId])
    await db.query('SELECT version FROM tg_carts WHERE user_id = $1 FOR UPDATE',[userId])
    return reader.getCart(userId)
  }
  return {
    ...reader, lockCart,
    async lockProfile(userId) {
      const {rows} = await db.query<{profile:UserContext}>(
        'SELECT profile FROM tg_users WHERE id = $1 FOR UPDATE',[userId])
      return rows[0]?.profile ?? null
    },
    async saveCart(userId, expected, next) {
      // Also support callers that did not first lockCart, including concurrent first writes.
      const lines = JSON.stringify(next)
      if (expected === 0) {
        await db.query('INSERT INTO tg_carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING',[userId])
      }
      const {rowCount} = await db.query(`
        UPDATE tg_carts SET version = version + 1
        WHERE user_id = $1 AND version = $2`, [userId,expected])
      if (rowCount !== 1) return false
      await db.query('DELETE FROM tg_lines WHERE user_id = $1',[userId])
      await db.query(`
        INSERT INTO tg_lines (user_id,dish_id,quantity)
        SELECT $1, line."dishId", line.quantity
        FROM jsonb_to_recordset($2::jsonb) AS line("dishId" text, quantity integer)`,[userId,lines])
      return true
    },
  }
}

export function postgresRepo(pool: Database): CommerceRepo {
  return {
    ...reads(pool),
    transaction: fn => inTransaction(pool, db => fn(transactionRepo(db))),
    saveCart: (id,version,next) => inTransaction(pool, db => transactionRepo(db).saveCart(id,version,next)),
  }
}

export function postgresEvalStore(pool: Database): EvalStore {
  return {
    async create(user, session) {
      if (user.userId !== session.userId) throw new Error('Session owner mismatch')
      await inTransaction(pool, async db => {
        await db.query('INSERT INTO tg_users (id,profile) VALUES ($1,$2::jsonb)',[user.userId,JSON.stringify(user)])
        await db.query('INSERT INTO tg_sessions (digest,user_id,expires_at) VALUES ($1,$2,$3)',
          [session.digest, user.userId, session.expiresAt])
      })
    },
    async lookup(digest, now) {
      const {rows} = await pool.query<{profile:UserContext,expiresAt:Date}>(`
        SELECT u.profile, s.expires_at AS "expiresAt" FROM tg_sessions s JOIN tg_users u ON u.id = s.user_id
        WHERE s.digest = $1 AND s.revoked_at IS NULL AND s.expires_at > $2`, [digest,now])
      return rows[0] ?? null
    },
    async revoke(digest) {
      await pool.query('UPDATE tg_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE digest = $1 AND revoked_at IS NULL',[digest])
    },
  }
}
