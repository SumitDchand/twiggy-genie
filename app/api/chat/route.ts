import {database} from '../../../src/server/runtime.ts'
import {postgresAccounts} from '../../../src/db/accounts.ts'
import {webSession} from '../../../src/server/webSession.ts'
import {createChat} from '../../../src/agent/chat.ts'
import {postgresChatStore} from '../../../src/agent/chatStore.ts'
import {postgresPreferenceStore} from '../../../src/agent/memoryStore.ts'
import {modelFromEnv} from '../../../src/server/model.server.ts'
import {checkoutEnabled} from '../../../src/server/features.ts'
import {openMeteo} from '../../../src/agent/weather.ts'
import {activeGroupOf,postgresGroups} from '../../../src/db/groups.ts'

export const runtime='nodejs'
const origin=process.env.APP_ORIGIN || (process.env.NODE_ENV==='development'?'http://127.0.0.1:3000':undefined)
const store=postgresAccounts(database)
// Default-off (R29): unset GENIE_MODEL_PROVIDER keeps model null, so chat messages get 503 as before.
// Only an explicit server environment can construct the Gemini adapter; the status (never a value) is logged once.
const provider=modelFromEnv(process.env,globalThis.fetch)
const checkout=checkoutEnabled(process.env)
if (provider.status!=='disabled') console.info('Genie model provider: '+provider.status)
export const POST=createChat({
  origin,
  accountConfigured: Boolean(process.env.DATABASE_URL),
  model:provider.model, // null unless explicitly configured; never browser- or request-selected.
  // Serverless instances share no memory: keep each session's conversation in PostgreSQL (src/db/chat.sql).
  store:postgresChatStore(database),
  // R32 (G2): likes, dislikes, spice and the order-history opt-in carry over to the account's next session.
  memory:postgresPreferenceStore(database),
  session:webSession(store,checkout),
  // R56: Genie says group orders aren't available when the group route is switched off (app/api/group/route.ts).
  groups:checkout&&process.env.TWIGGY_GROUPS!=='off',
  // R42 (bonus X4): live weather for open suggestions (city coordinates only). TWIGGY_WEATHER=off disables it.
  ...(process.env.TWIGGY_WEATHER==='off'?{}:{weather:openMeteo(globalThis.fetch)}),
  // R43: placing an order closes the host's open group link (best effort; chat ignores failures, e.g. no tg_groups table).
  orderPlaced:userId=>postgresGroups(database).close(userId,new Date()),
  // R59: a menu request during a group order shows the group's restaurant (read from tg_groups, so it survives a refresh).
  ...(checkout&&process.env.TWIGGY_GROUPS!=='off'?{activeGroup:activeGroupOf(database)}:{}),
})
