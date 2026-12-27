import {createHash, randomBytes, randomUUID, scrypt, timingSafeEqual} from 'node:crypto'
import {normalizeBudget,normalizeProfileInput} from '../domain/profile.ts'
import {estimatedAddress} from './delivery.ts'
import type {Clock, CommerceReads, UserContext} from '../domain/types.ts'
import {iconTone, initialOf} from '../domain/identity.ts'
import type {EvalSession} from './eval.ts'

export interface Login { userId:string, username:string, salt:Buffer, verifier:Buffer }
export interface AccountStore {
  create(login:Login, user:UserContext, session:EvalSession):Promise<boolean>
  find(username:string):Promise<Login|null>
  start(session:EvalSession):Promise<void>
  current(digest:string):Promise<{profile:UserContext,expiresAt:Date,username?:string}|null>
  update(digest:string, user:UserContext, version:number):Promise<boolean>
  revoke(digest:string):Promise<void>
}

const digest = (text:string)=>createHash('sha256').update(text).digest('hex')
const seconds = 86400
const error = (status:number,code:string)=>reply(status,{error:code})
function reply(status:number,body:object,cookie?:string) {
  const headers = new Headers({'cache-control':'no-store'})
  if (cookie) headers.set('set-cookie',cookie)
  return Response.json(body,{status,headers})
}
function derive(password:string,salt:Buffer) {
  return new Promise<Buffer>((resolve,reject)=>{
    scrypt(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024},
      (err,key)=>err ? reject(err) : resolve(key))
  })
}

async function parseForm(req:Request) {
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return null
  const reader=req.body?.getReader()
  if (!reader) return null
  const bytes=new Uint8Array(16384)
  let length=0
  for (;;) {
    const {done,value}=await reader.read()
    if (done) break
    if (length+value.length>bytes.length) {await reader.cancel();return null}
    bytes.set(value,length)
    length+=value.length
  }
  const fields:Record<string,string>=Object.create(null)
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length))
  for (const item of raw.replaceAll('+',' ').split('&')) {
    const i=item.indexOf('=')
    if (i<1) return null
    const key=decodeURIComponent(item.slice(0,i))
    if (Object.hasOwn(fields,key)) return null
    fields[key]=decodeURIComponent(item.slice(i+1))
  }
  return fields
}

type Catalog=Pick<CommerceReads,'listRestaurants'>
async function profileFields(fields:Record<string,string>,catalog:Catalog) {
  const address=fields.address?.trim()
  const control=/[\u0000-\u001f\u007f]/
  if (!address || address.length>180 || control.test(fields.address) ||
      typeof fields.allergens!=='string' || fields.allergens.length>512 || control.test(fields.allergens)) return null
  const {city,diet,budget}=fields
  // R32: the optional allergenAck form field ("yes") is the explicit tag-based ordering acknowledgement.
  if (fields.allergenAck!==undefined && fields.allergenAck!=='yes') return null
  const parsed=normalizeProfileInput({city,diet,budget,
    allergens:fields.allergens.trim() ? fields.allergens.split(',') : [],
    ...(fields.allergenAck==='yes'?{allergen_tags_acknowledged:true}:{})},{strict:true})
  if (!parsed.ok) return null
  const {served,...preferences}=parsed.value
  // Saved labels must fit again when the editor formats them with comma-space separators.
  if (!served || [...preferences.allergens,...preferences.unrecognizedAllergens].join(', ').length>512) return null
  const point=await estimatedAddress(catalog,preferences.city)
  // Keep the submitted address label. Distances use a disclosed estimate, never a geocoded claim.
  return {...preferences,address:{...point,label:address}}
}

const editKey=(hash:string,user:UserContext)=>digest('edit/'+hash+'/'+user.profileVersion)
function view(user:UserContext,hash:string,username?:string) {
  const {city,diet,budget,allergens,unrecognizedAllergens:unsupported}=user
  return {profile:{city,diet,budget,address:user.address?.label,allergens:[...allergens,...unsupported],
    allergenAck:user.allergenTagsAcknowledged===true},
    unsupported,editKey:editKey(hash,user),
    // R58: the signed-in person's own header icon (their login's first letter, a colour from their account id).
    ...(username?{icon:{letter:initialOf(username),tone:iconTone(user.userId),name:username}}:{})}
}

export function createAccountHandler(store:AccountStore,catalog:Catalog,clock:Clock,origin:string|undefined) {
  // Process-local backpressure for this draft. Production will need a shared limiter.
  const attempts=new Map<string,{until:number,count:number}>()
  let busy=0
  return async function handle(req:Request) {
    try {
      if (!origin || new URL(origin).origin!==origin) return error(503,'UNAVAILABLE')
      const secure=origin.startsWith('https://')
      if (!secure && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return error(503,'UNAVAILABLE')
      const name=secure?'__Host-twiggy':'twiggy-local'
      const cookie=(value:string)=>name+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+
        (value?seconds:0)+(secure?'; Secure':'')
      const tokens=(req.headers.get('cookie')??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(name+'='))
      const token=tokens.length===1 ? tokens[0].slice(name.length+1) : ''
      const hash=/^[A-Za-z0-9_-]{43}$/.test(token)?digest(token):null
      if (req.method!=='GET' && req.method!=='POST') return error(405,'METHOD')
      if ((req.method==='POST' || req.headers.has('origin')) && req.headers.get('origin')!==origin)
        return error(403,'ORIGIN')
      const fields=req.method==='POST'?await parseForm(req).catch(()=>null):null
      const action=req.method==='GET'?'current':fields?.action
      const profileKeys=['address','city','diet','budget','allergens']
      // allergenAck (R32) is the one optional profile field: present only when the box is ticked.
      const exact=(keys:string[])=>fields && Object.keys(fields).length===keys.length+1+
        (keys.includes('allergens')&&Object.hasOwn(fields,'allergenAck')?1:0) &&
        keys.every(k=>Object.hasOwn(fields,k))
      if (action==='logout' && exact([])) {
        if (tokens.length>1) return error(400,'AMBIGUOUS_SESSION')
        if (hash) await store.revoke(hash)
        return reply(200,{signedOut:true},cookie(''))
      }
      if (req.method==='GET' || action==='update') {
        if (!hash) return error(401,'SIGNED_OUT')
        const current=await store.current(hash)
        if (!current || current.expiresAt<=clock.now()) return error(401,'SIGNED_OUT')
        const user=current.profile
        if (req.method==='GET') return reply(200,view(user,hash,current.username))
        if (!fields || !exact([...profileKeys,'editKey'])) return error(400,'INVALID')
        if (fields.editKey!==editKey(hash,user)) return error(409,'REFRESH')
        const changes=await profileFields(fields,catalog)
        if (!changes) return error(400,'INVALID')
        const next={...changes,userId:user.userId,profileVersion:user.profileVersion+1}
        if (current.expiresAt<=clock.now() || !await store.update(hash,next,user.profileVersion))
          return error(409,'REFRESH')
        return reply(200,view(next,hash,current.username))
      }
      // R58: the cart's inline "Increase budget" (Genie and group pages). Only the signed-in user's own saved budget, only
      // with the same edit key as the profile form, applied as one new profile version. Nothing else is changed.
      if (action==='budget') {
        if (!hash) return error(401,'SIGNED_OUT')
        const current=await store.current(hash)
        if (!current || current.expiresAt<=clock.now()) return error(401,'SIGNED_OUT')
        const user=current.profile
        if (!fields || !exact(['budget','editKey'])) return error(400,'INVALID')
        if (fields.editKey!==editKey(hash,user)) return error(409,'REFRESH')
        const budget=normalizeBudget(fields.budget)
        if (budget===null || budget>9_999_999) return error(400,'INVALID')
        const next={...user,budget,profileVersion:user.profileVersion+1}
        if (!await store.update(hash,next,user.profileVersion)) return error(409,'REFRESH')
        return reply(200,view(next,hash,current.username))
      }
      if (!fields || (action!=='signup' && action!=='login') ||
          !exact(['username','password',...action==='signup'?profileKeys:[]])) return error(400,'INVALID')
      const username=fields.username.trim().toLowerCase()
      const password=fields.password
      if (!/^[a-z0-9_]{3,32}$/.test(username) || password.length>256 || !password.trim() ||
          (action==='signup' && [...password].length<15)) return error(400,'INVALID')
      const now=clock.now().getTime()
      for (const [k,v] of attempts) if (v.until<=now) attempts.delete(k)
      const entry=attempts.get(username)??{until:now+60000,count:0}
      if (busy>=2 || entry.count>=8 || (attempts.size>=1000 && !attempts.has(username))) return error(429,'SLOW_DOWN')
      attempts.set(username,entry)
      entry.count++
      busy++
      try {
        const saved=action==='login'?await store.find(username):null
        const salt=saved?.salt??randomBytes(16)
        const verifier=await derive(password,salt)
        if (action==='login' && (!saved || !timingSafeEqual(saved.verifier,verifier))) return error(401,'LOGIN_FAILED')
        const userId=saved?.userId??randomUUID()
        const value=randomBytes(32).toString('base64url')
        const session={userId,digest:digest(value),expiresAt:new Date(clock.now().getTime()+seconds*1000)}
        if (action==='signup') {
          const preferences=await profileFields(fields,catalog)
          if (!preferences) return error(400,'INVALID')
          const user={...preferences,userId,profileVersion:1}
          if (!await store.create({username,userId,salt,verifier},user,session)) return error(409,'NAME_TAKEN')
          return reply(201,view(user,session.digest,username),cookie(value))
        }
        await store.start(session)
        const result=await store.current(session.digest)
        if (!result || result.profile.userId!==userId || result.expiresAt<=clock.now()) return error(503,'UNAVAILABLE')
        return reply(200,view(result.profile,session.digest,result.username??username),cookie(value))
      } finally {busy--}
    } catch {return error(503,'UNAVAILABLE')}
  }
}
