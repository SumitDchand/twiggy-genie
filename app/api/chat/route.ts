import {createHash} from 'node:crypto'
import {database} from '../../../src/server/runtime.ts'
import {postgresAccounts} from '../../../src/db/accounts.ts'
import {openMcp} from '../../../src/agent/mcp.ts'
import {createChat} from '../../../src/agent/chat.ts'

export const runtime='nodejs'
const origin=process.env.APP_ORIGIN || (process.env.NODE_ENV==='development'?'http://127.0.0.1:3000':undefined)
const store=postgresAccounts(database)
export const POST=createChat({
  origin,
  accountConfigured: Boolean(process.env.DATABASE_URL),
  model:null, // No test provider, browser-selected provider or implicit external call.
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
      open:signal=>openMcp(site,bearer,signal)}
  },
})
