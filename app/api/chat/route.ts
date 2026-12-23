import {createHash} from 'node:crypto'
import {database} from '../../../src/server/runtime.ts'
import {postgresAccounts} from '../../../src/db/accounts.ts'
import {openMcp} from '../../../src/agent/mcp.ts'
import {createChat} from '../../../src/agent/chat.ts'
import {modelFromEnv} from '../../../src/server/model.server.ts'
import {checkoutEnabled} from '../../../src/server/features.ts'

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
  async session(req,site) {
    const name=site.startsWith('https://')?'__Host-twiggy=':'twiggy-local='
    const matches=(req.headers.get('cookie')??'').split(';').map(c=>c.trim()).filter(c=>c.startsWith(name))
    if (matches.length!==1) return null
    const bearer=matches[0].slice(name.length)
    if (!/^[A-Za-z0-9_-]{43}$/.test(bearer)) return null
    const key=createHash('sha256').update(bearer).digest('hex')
    const current=await store.current(key)
    if (!current) return null
    return {key,expires:current.expiresAt.getTime(),profileVersion:current.profile.profileVersion,
      open:signal=>openMcp(site,bearer,signal,{checkout})}
  },
})
