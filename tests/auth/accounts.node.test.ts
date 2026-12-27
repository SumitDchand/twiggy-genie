import test from 'node:test'
import assert from 'node:assert/strict'
import { createAccountHandler, type AccountStore, type Login } from '../../src/auth/accounts.ts'
import type { EvalSession } from '../../src/auth/eval.ts'
import type { UserContext, Restaurant } from '../../src/domain/types.ts'

const origin = 'http://127.0.0.1:3000'
const profile = {address:'12 Sample Road',city:'Bangalore',diet:'veg',budget:'500',allergens:'peanuts, sesame'}
const identity = {username:'Sample_1',password:'synthetic input for tests only'}
function setup(site=origin) {
  const accounts = new Map<string,Login>()
  const users = new Map<string,UserContext>()
  const sessions = new Map<string,EvalSession>()
  let now = 0
  const store:AccountStore = {
    async create(login,user,s) {
      if (accounts.has(login.username)) return false
      accounts.set(login.username,login)
      users.set(user.userId,user)
      sessions.set(s.digest,s)
      return true
    },
    async find(name) {return accounts.get(name) ?? null},
    async start(s) {sessions.set(s.digest,s)},
    async current(digest) {
      const s = sessions.get(digest)
      const login = s && [...accounts.values()].find(a=>a.userId===s.userId)
      return s ? {profile:users.get(s.userId)!,expiresAt:s.expiresAt,username:login?.username} : null
    },
    async update(digest,user,version) {
      if (sessions.get(digest)?.userId!==user.userId || users.get(user.userId)?.profileVersion!==version) return false
      users.set(user.userId,user)
      return true
    },
    async revoke(digest) {sessions.delete(digest)},
  }
  const catalog = {async listRestaurants() {
    return Array.from({length:20},(_,i)=>({id:'R'+i,city:'Bengaluru',lat:12,lng:77} as Restaurant))
  }}
  const handler = createAccountHandler(store,catalog,{now:()=>new Date(now)},site)
  function request(fields?:Record<string,string>|URLSearchParams,cookie='',from=site) {
    return handler(new Request(site+'/api/auth',{method:fields?'POST':'GET',headers:{origin:from,cookie},
      body:fields ? new URLSearchParams(fields) : undefined}))
  }
  return {request,store,accounts,users,sessions,expire:()=>{now+=86400000}}
}
const cookieOf = (res:Response)=>res.headers.get('set-cookie')!.split(';')[0]
const signup = {action:'signup',...identity,...profile}

test('Web signup, canonical profile, login, changed restrictions, stale form, logout and expiry',async()=>{
  const {request,accounts,users,sessions,expire} = setup()
  const created = await request(signup)
  assert.equal(created.status,201)
  assert.match(created.headers.get('set-cookie')!,/HttpOnly/)
  assert.match(created.headers.get('set-cookie')!,/SameSite=Strict/)
  const cookie = cookieOf(created)
  assert.ok(!JSON.stringify([...accounts.values()]).includes(identity.password))
  assert.ok(!JSON.stringify([...sessions.values()]).includes(cookie.split('=')[1]))
  const body = await created.json()
  assert.deepEqual(body.profile,{...profile,city:'Bengaluru',allergens:['peanut','sesame'],budget:500,allergenAck:false})
  assert.deepEqual(body.unsupported,['sesame'])
  assert.deepEqual(Object.keys(body).sort(),['editKey','icon','profile','unsupported'])
  // R58: the header icon is the login's first letter and a tone from the account id; nothing else about the person.
  assert.deepEqual(Object.keys(body.icon).sort(),['letter','name','tone'])
  assert.equal(body.icon.letter,'S'); assert.equal(body.icon.name,'sample_1'); assert.ok(body.icon.tone>=0&&body.icon.tone<10)
  assert.equal((await request(signup)).status,409)
  assert.equal(users.size,1)
  assert.equal((await request({action:'login',...identity,password:'wrong password value'})).status,401)
  const login = await request({action:'login',...identity,username:'sample_1'})
  const second = cookieOf(login)
  assert.notEqual(second,cookie)
  const edit = {action:'update',...profile,allergens:'tree nut',editKey:body.editKey}
  assert.equal((await request(edit,second)).status,409)
  assert.equal((await request(edit,cookie)).status,200)
  assert.equal((await request(edit,cookie)).status,409)
  const current = await (await request(undefined,second)).json()
  assert.deepEqual(current.profile.allergens,['tree_nut'])
  assert.equal([...users.values()][0].profileVersion,2)
  assert.equal((await request({action:'logout'},cookie)).status,200)
  assert.equal((await request(undefined,cookie)).status,401)
  assert.equal((await request(undefined,second)).status,200)
  expire()
  assert.equal((await request(undefined,second)).status,401)
})

test('Web boundary rejects malformed, duplicate and foreign input before storing anything',async()=>{
  const {request,users,sessions} = setup()
  assert.equal((await request(signup,'','https://other.invalid')).status,403)
  assert.equal((await request(signup,'','')).status,403)
  const duplicate = new URLSearchParams(signup)
  duplicate.append('allergens','')
  assert.equal((await request(duplicate)).status,400)
  const cases:Record<string,string>[]=[{userId:'other'},{address:' '},{city:'outside'},{allergens:'soy,'},{budget:'1.5'},
    {diet:'unknown'},{password:'short'},{address:'x'.repeat(17000)},{allergens:'milk\0'}]
  for (const extra of cases) {
    assert.equal((await request({...signup,...extra})).status,400)
  }
  assert.equal((await request({action:'update',...profile,editKey:'invalid'})).status,401)
  assert.equal(users.size+sessions.size,0)
})

test('Secure cookie, duplicate cookie rejection and one winner for two edits of the same revision',async()=>{
  const {request,users} = setup('https://twiggy.invalid')
  const res=await request(signup)
  assert.match(res.headers.get('set-cookie')!,/^__Host-twiggy=.*; Secure$/)
  const cookie=cookieOf(res)
  assert.equal((await request(undefined,cookie+'; '+cookie)).status,401)
  const {editKey}=await res.json()
  const responses=await Promise.all(['soy','egg'].map(allergens=>
    request({...profile,action:'update',editKey,allergens},cookie)))
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
  assert.equal([...users.values()][0].profileVersion,2)
  assert.equal((await setup('http://twiggy.invalid').request(signup)).status,503)
})

test('Web account isolation and store failure redaction',async()=>{
  const {request,store} = setup()
  const a=await request(signup)
  const b=await request({...signup,username:'another_user',address:'8 Second Lane'})
  assert.equal((await (await request(undefined,cookieOf(b))).json()).profile.address,'8 Second Lane')
  assert.equal((await (await request(undefined,cookieOf(a))).json()).profile.address,profile.address)
  store.current=async()=>{throw Error('synthetic diagnostic')}
  const failure=await request(undefined,cookieOf(a))
  assert.equal(failure.status,503)
  assert.equal(failure.headers.get('cache-control'),'no-store')
  assert.doesNotMatch(await failure.text(),/diagnostic/)
})

test('An invalid single-line restriction cannot be rewritten by a browser text input',async()=>{
  const {request,users}=setup()
  const created=await request(signup)
  const {editKey}=await created.json()
  const cookie=cookieOf(created)
  const send=(allergens:string)=>request({...profile,action:'update',editKey,allergens},cookie)
  // If stored, a text input would silently turn this unsupported label into "peanut".
  assert.equal((await send('pea\r\nnut')).status,400)
  assert.equal((await send('soy,'+'x'.repeat(508))).status,400)
  assert.equal([...users.values()][0].profileVersion,1)
  assert.deepEqual([...users.values()][0].unrecognizedAllergens,['sesame'])
  assert.equal((await send('soy,'+'x'.repeat(507))).status,200)
})

test('Logout cannot report revocation with ambiguous session cookies',async()=>{
  const {request}=setup()
  const a=cookieOf(await request(signup))
  const b=cookieOf(await request({...signup,username:'sample_2'}))
  const result=await request({action:'logout'},a+'; '+b)
  assert.equal(result.status,400)
  assert.equal(result.headers.has('set-cookie'),false)
  assert.equal((await request(undefined,a)).status,200)
  assert.equal((await request(undefined,b)).status,200)
})

// R58: "Budget reached · +" saves a higher budget to the signed-in person's own profile, only on Apply.
test('Budget action: signed in, current form, valid amount, own profile only',async()=>{
  const {request,users} = setup()
  const created = await request(signup)
  const cookie = cookieOf(created)
  const {editKey} = await created.json()
  const other = await request({...signup,username:'other_2'})
  const otherCookie = cookieOf(other)
  const otherId = [...users.values()].find(u=>u.budget===500&&u.userId!==[...users.values()][0].userId)!.userId
  assert.equal((await request({action:'budget',budget:'2000',editKey})).status,401,'signed out')
  assert.equal((await request({action:'budget',budget:'2000'},cookie)).status,400,'needs the edit key')
  assert.equal((await request({action:'budget',budget:'2000',editKey,diet:'nonveg'},cookie)).status,400,'nothing else changes')
  for (const bad of ['abc','-5','10000000',''])
    assert.equal((await request({action:'budget',budget:bad,editKey},cookie)).status,400,bad)
  assert.equal((await request({action:'budget',budget:'2000',editKey},otherCookie)).status,409,'another person’s form key is refused')
  const before = structuredClone([...users.values()])
  const ok = await request({action:'budget',budget:'2000',editKey},cookie)
  assert.equal(ok.status,200)
  const saved = await ok.json()
  assert.equal(saved.profile.budget,2000)
  assert.deepEqual({...saved.profile,budget:500},{...profile,city:'Bengaluru',allergens:['peanut','sesame'],budget:500,allergenAck:false},'only the budget changed')
  assert.equal(saved.icon.name,'sample_1')
  const mine = [...users.values()].find(u=>u.budget===2000)!
  assert.equal(mine.profileVersion,before.find(u=>u.userId===mine.userId)!.profileVersion+1)
  assert.equal(users.get(otherId)!.budget,500,'the other account is untouched')
  // The old key is now stale (the profile moved on): a second Apply with it is refused.
  assert.equal((await request({action:'budget',budget:'3000',editKey},cookie)).status,409)
  assert.equal((await request({action:'budget',budget:'3000',editKey:saved.editKey},cookie)).status,200)
})
