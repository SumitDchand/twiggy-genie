import {starterChips} from './starters.ts'
import {randomUUID} from 'node:crypto'
import {cartSnapshot,isNewChat,newConversation,rememberRestrictions,turn} from './genie.ts'
import type {Event,GenieModel,Tools} from './contract.ts'
import type {WeatherSource} from './weather.ts'
import {memoryChatStore,type ChatRow,type ChatStore} from './chatStore.ts'
import {encodeMemory,type MemoryStore} from './memoryStore.ts'

// Session key is server-derived. A new cursor is issued only at the end of each stream.
// Never reconstruct a preview, history, owner or tool result from browser input.
export type Session = {key:string,profileVersion:number,expires:number,city?:string,userId?:string,open:(signal:AbortSignal)=>Promise<Tools&{close():Promise<void>}>}
// A turn holds a lease longer than its own 45 s abort, so an instance that dies mid-turn unlocks the session.
const LEASE_MS=60000
// R59: the opening chips are a nicety and must never hold back the cart check: four menu searches on a slow database
// made the page's sync miss its 20 s deadline ("Connection interrupted"). Past this, the page keeps its general chips.
export const STARTERS_MS=2500
function within<T>(work:Promise<T>,ms:number):Promise<T|undefined> {
  let timer:Parameters<typeof clearTimeout>[0]
  return Promise.race([work,new Promise<undefined>(r=>{timer=setTimeout(()=>r(undefined),ms)})]).finally(()=>clearTimeout(timer))
}
interface Options {
  session:(request:Request,origin:string)=>Promise<Session|null>
  origin:string|undefined
  accountConfigured?:boolean
  model:GenieModel|null
  /** R42 (bonus X4): optional live weather by city; absent in tests and when TWIGGY_WEATHER=off. */
  weather?:WeatherSource
  /** R56: group links are switched on, for Genie's group-order answer. Omitted: follows checkout. */
  groups?:boolean
  /** R59: the host's open group link (its restaurant), for menu requests during a group order. Throws if unreadable. */
  activeGroup?:(userId:string)=>Promise<{restaurantId:string}|null>
  /** R43: called once after a turn placed an order (closes the host's group link). Failures are ignored. */
  orderPlaced?:(userId:string)=>Promise<void>
  now?:()=>number
  /** Shared conversation storage. Defaults to process memory; production passes PostgreSQL (chatStore.ts). */
  store?:ChatStore
  /** R32 (G2): per-account preference memory across sessions (memoryStore.ts). Omitted: memory lasts one session. */
  memory?:MemoryStore
}

async function input(req:Request) {
  if (req.headers.get('content-type')?.split(';')[0]!=='application/x-www-form-urlencoded') return
  const reader=req.body?.getReader()
  if (!reader) return
  const buf=new Uint8Array(16384)
  let size=0
  for (;;) {
    const {value,done}=await reader.read()
    if (done) break
    if (size+value.length>buf.length) {await reader.cancel();return}
    buf.set(value,size)
    size+=value.length
  }
  const data=new URLSearchParams(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,size)))
  // R58: a read-only cart refresh (the host page during a group order). It never runs a turn.
  if (data.size===1&&data.get('refresh')==='cart') return {refresh:true as const}
  const message=data.get('message')?.trim()
  const cursor=data.get('cursor')
  // R59: from=review marks the review page's own "Review order" button; it is accepted only with the exact checkout command.
  const review=data.get('from')==='review'&&message==='checkout'
  if (data.size!==(review?3:2)||message===undefined||cursor===null||message.length>1000||cursor.length>64) return
  return {message,cursor,review}
}

const remembered=(s:{tastes:Parameters<typeof encodeMemory>[0]['tastes'],useHistory:boolean,recentOrders:string[]})=>
  encodeMemory({tastes:s.tastes,useHistory:s.useHistory,recentOrders:s.recentOrders})

export function createChat({session,origin,accountConfigured,model,now=Date.now,store=memoryChatStore(),memory,weather,orderPlaced,groups,activeGroup}:Options) {
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
    ...(!model?{'X-Genie-Chat':'disabled'}:{})}
  const fail=(status:number)=>new Response(null,{status,headers})
  return async (req:Request)=>{
    if (req.method!=='POST') return fail(405)
    if (!origin) return fail(503)
    if (req.headers.get('origin')!==origin) return fail(403)
    if (accountConfigured===false) return fail(503)
    const data=await input(req).catch(()=>undefined)
    if (!data) return fail(400)
    const user=await session(req,origin).catch(()=>undefined)
    if (user===undefined) return fail(503)
    if (!user||user.expires<=now()) return fail(401)
    if ('refresh' in data) {
      // R58: the cart only, through the same tools and checks as a turn. No lease is claimed and the model never runs;
      // while a turn runs (it sends its own cart) or the profile changed, 409. When the cart differs from the one this
      // conversation last showed (a friend added a dish), the new snapshot is recorded with a compare-and-set write, so
      // the host's next message isn't stopped as "changed elsewhere" for a change their page has just shown. Any pending
      // approval was for the old cart and is dropped, and the cursor rotates: the page gets the new one, another tab
      // must resync first.
      try {
        const existing=await store.load(user.key,now())
        if (!existing||(existing.busyUntil??0)>now()||existing.profileVersion!==user.profileVersion) return fail(409)
        const tools=await user.open(AbortSignal.any([req.signal,AbortSignal.timeout(15000)]))
        try {
          const {cart,snapshot}=await cartSnapshot(existing.state,tools,user.profileVersion)
          let cursor:string|undefined
          if (existing.cursor&&existing.state.lastSnapshot!==undefined&&snapshot!==existing.state.lastSnapshot) {
            cursor=randomUUID()
            const state={...existing.state,lastSnapshot:snapshot,pending:undefined,swap:undefined}
            const saved=await store.write(user.key,existing.version,
              {state,cursor,busyUntil:null,expires:existing.expires,profileVersion:existing.profileVersion},{now:now(),idle:true})
            if (typeof saved!=='number') return fail(409)
          }
          return new Response(JSON.stringify({type:'cart',cart,...(cursor?{cursor}:{})}),{headers:{...headers,'Content-Type':'application/json; charset=utf-8'}})
        } finally { await tools.close().catch(()=>{}) }
      } catch { return fail(503) }
    }
    let version:number
    let entry:ChatRow
    try {
      await store.sweep(now())
      const existing=await store.load(user.key,now())
      if ((existing?.busyUntil??0)>now() || (data.message && (!data.cursor||existing?.cursor!==data.cursor))) return fail(409)
      entry=existing??{state:newConversation(),cursor:'',busyUntil:null,expires:user.expires,profileVersion:user.profileVersion,version:0}
      // R32: a session's first conversation starts from the account's saved preferences. A failed read starts fresh.
      if (!existing && memory) {
        const saved=await memory.load(user.key).catch(()=>undefined)
        if (saved) Object.assign(entry.state,saved)
      }
      const expected=existing?existing.version:null
      if (entry.profileVersion!==user.profileVersion) {
        entry.state.pending=undefined
        entry.state.choices=[]
        entry.state.swap=undefined
        entry.state.replace=undefined
        entry.profileVersion=user.profileVersion
        if (data.message) {
          await store.write(user.key,expected,{...entry,cursor:'',busyUntil:null},{now:now(),idle:true})
          return fail(409)
        }
      }
      if (data.message && !model) return fail(503)
      // Claim with compare-and-set. The stored copy never carries a pending approval while the turn runs: if this
      // instance dies or loses its lease, no "yes" can act on the old preview (it must be shown again).
      const claimed=await store.write(user.key,expected,
        {...entry,state:{...entry.state,pending:undefined},cursor:'',busyUntil:now()+LEASE_MS,expires:user.expires},{now:now(),idle:true})
      if (claimed==='full') return fail(503)
      if (claimed===null) return fail(409)
      version=claimed
    } catch { return fail(503) }
    const state=entry.state
    const before=remembered(state)
    const abort=new AbortController()
    const signal=AbortSignal.any([req.signal,abort.signal,AbortSignal.timeout(45000)])
    const encoder=new TextEncoder()
    const stream=new ReadableStream({
      async start(controller) {
        let placed=false
        const emit=(event:Event)=>{
          if (event.type==='order') placed=true
          if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event)+'\n'))
        }
        let tools:Awaited<ReturnType<Session['open']>>|undefined
        let cursor=''
        try {
          tools=await user.open(signal)
          const city=user.city,source=weather
          await turn(state,data.message,{model,tools,emit,signal,now,profileVersion:user.profileVersion,...(groups===undefined?{}:{groups}),
            ...(data.review?{reviewPage:true}:{}),
            ...(activeGroup&&user.userId?{activeGroup:()=>activeGroup(user.userId!)}:{}),
            ...(source&&city?{weather:()=>source(city,signal)}:{})})
          signal.throwIfAborted()
          cursor=randomUUID()
        } catch {
          if (!tools && !isNewChat(data.message)) rememberRestrictions(state,data.message)
          state.pending=undefined
          if (!tools) emit({type:'cart',cart:null})
          else emit({type:'text',text:'Connection interrupted. Check your cart before continuing.'})
        }
        // Release the lease with the new state. The cursor is issued only if this exact claim was saved; a lost
        // save keeps the claim-time copy, which has no pending approval.
        const saved=await store.write(user.key,version,
          {state,cursor,busyUntil:null,expires:user.expires,profileVersion:user.profileVersion},{now:now(),idle:false}).catch(()=>null)
        // R32: keep changed preferences for the account's later sessions (best effort; the chat itself is saved above).
        if (memory && remembered(state)!==before)
          await memory.save(user.key,{tastes:state.tastes,useHistory:state.useHistory,recentOrders:state.recentOrders}).catch(()=>{})
        // R43: an order placed this turn closes the host's group link, so friends cannot add to the next, empty cart.
        if (placed && orderPlaced && user.userId) await orderPlaced(user.userId).catch(()=>{})
        try {
          // R39: on the read-only sync that opens the page, the intro chips start with a dish this user can order.
          const starters=cursor&&!data.message&&tools?await within(starterChips(tools).catch(()=>undefined),STARTERS_MS):undefined
          if (cursor && typeof saved==='number') emit({type:'done',cursor,model:!!model,checkout:tools!.checkout,useHistory:state.useHistory,
            next:state.next??[],...(state.guess&&state.next?.[0]===state.guess?{guess:state.guess}:{}),...(starters?{starters}:{})})
          else if (cursor) emit({type:'text',text:'Connection interrupted. Check your cart before continuing.'})
        } finally {
          if (!abort.signal.aborted) controller.close()
          await tools?.close().catch(()=>{})
        }
      },
      cancel(){abort.abort()},
    })
    return new Response(stream,{headers:{...headers,'Content-Type':'application/x-ndjson; charset=utf-8'}})
  }
}
