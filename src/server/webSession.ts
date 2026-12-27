// Signed-in web session for the Genie routes (chat and live tracking). The cookie bearer never leaves the server:
// only its SHA-256 digest keys server state, and tools are opened against the app's own /mcp with that bearer.
import {createHash} from 'node:crypto'
import {openMcp} from '../agent/mcp.ts'
import type {postgresAccounts} from '../db/accounts.ts'

function cookieBearer(req:Request,site:string) {
  const name=site.startsWith('https://')?'__Host-twiggy=':'twiggy-local='
  const matches=(req.headers.get('cookie')??'').split(';').map(c=>c.trim()).filter(c=>c.startsWith(name))
  if (matches.length!==1) return null
  const bearer=matches[0].slice(name.length)
  return /^[A-Za-z0-9_-]{43}$/.test(bearer)?bearer:null
}

/** R42: the signed-in web user's current profile (for /api/group), or null. Same cookie rules as webSession. */
export function webUser(store:ReturnType<typeof postgresAccounts>) {
  return async (req:Request,site:string)=>{
    const bearer=cookieBearer(req,site)
    if (!bearer) return null
    return (await store.current(createHash('sha256').update(bearer).digest('hex')))?.profile??null
  }
}

/** R59: the signed-in person for read-only pages (/api/orders): their user id and login name only, or null. */
export function webAccount(store:ReturnType<typeof postgresAccounts>) {
  return async (req:Request,site:string)=>{
    const bearer=cookieBearer(req,site)
    if (!bearer) return null
    const current=await store.current(createHash('sha256').update(bearer).digest('hex'))
    return current?{userId:current.profile.userId,name:current.username??'You'}:null
  }
}

export function webSession(store:ReturnType<typeof postgresAccounts>,checkout:boolean) {
  return async (req:Request,site:string)=>{
    const bearer=cookieBearer(req,site)
    if (!bearer) return null
    const key=createHash('sha256').update(bearer).digest('hex')
    const current=await store.current(key)
    if (!current) return null
    return {key,expires:current.expiresAt.getTime(),profileVersion:current.profile.profileVersion,city:current.profile.city,userId:current.profile.userId,
      open:(signal:AbortSignal)=>openMcp(site,bearer,signal,{checkout})}
  }
}
