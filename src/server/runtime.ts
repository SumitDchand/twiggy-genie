import { createEvalAuth } from '../auth/eval.ts'
import { openPool } from '../db/pool.ts'
import { postgresEvalStore, postgresRepo, transactionRepo } from '../db/postgres.ts'
import { postgresCheckoutRepo } from '../checkout-store/postgres.ts'
import type { Database } from '../db/transaction.ts'
import type { Runtime } from '../domain/types.ts'

// No network during build. Do not fall back to the test double or pg defaults.
const local = globalThis as typeof globalThis & {twiggyPool?: ReturnType<typeof openPool>}
function pool() {
  return local.twiggyPool ??= openPool(process.env.DATABASE_URL)
}
export const database: Database = {
  async connect() { return pool().connect() },
  async query(sql,values) { return pool().query(sql,values) },
}
const clock = {now: () => new Date()}
const repo = postgresRepo(database)
const auth = createEvalAuth(postgresEvalStore(database),repo,clock)
export const runtime: Runtime = {repo,auth,clock}
// Staged for the authenticated S2 test route. The public route keeps importing runtime.
export const checkoutRuntime = {
  ...runtime,
  repo: postgresCheckoutRepo(database,repo,transactionRepo),
} satisfies Runtime
export const issueEvalToken = auth.post
