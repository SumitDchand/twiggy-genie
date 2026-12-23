import { openPool } from '../src/db/pool.ts'
import { seed } from '../src/db/seed.ts'

const pool = openPool(process.env.DATABASE_URL)
try {
  console.log(JSON.stringify(await seed(pool)))
} catch {
  console.error('Seed failed. Check the dedicated database, schema permissions and catalog integrity.')
  process.exitCode = 1
} finally {
  await pool.end()
}
