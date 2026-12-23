import {database} from '../../../src/server/runtime.ts'
import {postgresAccounts} from '../../../src/db/accounts.ts'
import {createTracking} from '../../../src/agent/tracking.ts'
import {webSession} from '../../../src/server/webSession.ts'
import {checkoutEnabled} from '../../../src/server/features.ts'

// R31 (G3): live order status over Server-Sent Events. Read-only; see src/agent/tracking.ts.
export const runtime='nodejs'
export const dynamic='force-dynamic'
export const maxDuration=60
const origin=process.env.APP_ORIGIN || (process.env.NODE_ENV==='development'?'http://127.0.0.1:3000':undefined)
export const GET=createTracking({origin,session:webSession(postgresAccounts(database),checkoutEnabled(process.env))})
