import {checkoutRuntime, database} from '../../../src/server/runtime.ts'
import {postgresAccounts} from '../../../src/db/accounts.ts'
import {postgresGroups} from '../../../src/db/groups.ts'
import {webUser} from '../../../src/server/webSession.ts'
import {checkoutEnabled} from '../../../src/server/features.ts'
import {createCommerceService} from '../../../src/domain/commerce.ts'
import {createGroupService} from '../../../src/domain/group.ts'
import {createGroupRoute} from '../../../src/server/groupRoute.ts'

// R42 (bonus X3): group orders from a shared link (src/domain/group.ts). Needs checkout (the same cart store as /mcp).
export const runtime='nodejs'
export const dynamic='force-dynamic'
const origin=process.env.APP_ORIGIN || (process.env.NODE_ENV==='development'?'http://127.0.0.1:3000':undefined)
const service=checkoutEnabled(process.env)&&process.env.TWIGGY_GROUPS!=='off'?
  createGroupService(postgresGroups(database),createCommerceService(checkoutRuntime.repo)):null
export const POST=createGroupRoute({origin,user:webUser(postgresAccounts(database)),service})
