import {checkoutRuntime, database} from '../../../../src/server/runtime.ts'
import {postgresAccounts} from '../../../../src/db/accounts.ts'
import {groupStampOf, postgresGroups} from '../../../../src/db/groups.ts'
import {webUser} from '../../../../src/server/webSession.ts'
import {checkoutEnabled} from '../../../../src/server/features.ts'
import {createCommerceService} from '../../../../src/domain/commerce.ts'
import {createGroupService} from '../../../../src/domain/group.ts'
import {createGroupStream} from '../../../../src/server/groupStream.ts'

// R60: the group cart, pushed (src/server/groupStream.ts). Each stream lasts 25 s and the page reconnects.
export const runtime='nodejs'
export const dynamic='force-dynamic'
export const maxDuration=30
const origin=process.env.APP_ORIGIN || (process.env.NODE_ENV==='development'?'http://127.0.0.1:3000':undefined)
const on=checkoutEnabled(process.env)&&process.env.TWIGGY_GROUPS!=='off'
const service=on?createGroupService(postgresGroups(database),createCommerceService(checkoutRuntime.repo)):null
export const POST=createGroupStream({origin,user:webUser(postgresAccounts(database)),service,stamp:on?groupStampOf(database):null})
