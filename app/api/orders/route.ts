import {database} from '../../../src/server/runtime.ts'
import {postgresAccounts} from '../../../src/db/accounts.ts'
import {postgresOrders} from '../../../src/db/orders.ts'
import {webAccount} from '../../../src/server/webSession.ts'
import {checkoutEnabled} from '../../../src/server/features.ts'
import {createOrdersRoute} from '../../../src/server/ordersRoute.ts'

// R59: the Orders page's list of the signed-in person's own orders (src/server/ordersRoute.ts). Read-only.
export const runtime='nodejs'
export const dynamic='force-dynamic'
const origin=process.env.APP_ORIGIN || (process.env.NODE_ENV==='development'?'http://127.0.0.1:3000':undefined)
const orders=postgresOrders(database)
export const GET=createOrdersRoute({origin,checkout:checkoutEnabled(process.env),account:webAccount(postgresAccounts(database)),list:id=>orders.list(id)})
