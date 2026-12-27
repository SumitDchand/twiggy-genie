import {checkoutRuntime, database} from '../../../src/server/runtime.ts'
import {postgresAccounts} from '../../../src/db/accounts.ts'
import {activeGroupOf, postgresGroups} from '../../../src/db/groups.ts'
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
// R59: /group without a link shows the host's own open group (restaurant and closing time), never its token.
const hosting=activeGroupOf(database)
const mine=service?async (me:{userId:string}) => {
  const g=await hosting(me.userId)
  const place=g?await checkoutRuntime.repo.getRestaurant(g.restaurantId):null
  return g&&place?{restaurant:place.name,expiresAt:g.expiresAt.toISOString()}:null
}:undefined
export const POST=createGroupRoute({origin,user:webUser(postgresAccounts(database)),service,mine})
