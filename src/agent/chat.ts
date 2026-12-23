import {randomUUID} from 'node:crypto'
import {newConversation,rememberRestrictions,turn,type Conversation} from './genie.ts'
import type {Event,GenieModel,Tools} from './contract.ts'

// Session key is server-derived. A new cursor is issued only at the end of each stream.
// Never reconstruct a preview, history, owner or tool result from browser input.
export type Session = {key:string,profileVersion:number,expires:number,open:(signal:AbortSignal)=>Promise<Tools&{close():Promise<void>}>}
type Entry = {state:Conversation,cursor:string,busy:boolean,expires:number,profileVersion:number}
interface Options {
  session:(request:Request,origin:string)=>Promise<Session|null>
  origin:string|undefined
  accountConfigured?:boolean
  model:GenieModel|null
  now?:()=>number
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
  const message=data.get('message')?.trim()
  const cursor=data.get('cursor')
  if (data.size!==2||message===undefined||cursor===null||message.length>1000||cursor.length>64) return
  return {message,cursor}
}

export function createChat({session,origin,accountConfigured,model,now=Date.now}:Options) {
  const entries=new Map<string,Entry>()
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
    for (const [key,e] of entries) if (e.expires<=now()&&!e.busy) entries.delete(key)
    const existing=entries.get(user.key)
    if (existing?.busy || (data.message && (!data.cursor||existing?.cursor!==data.cursor))) return fail(409)
    if (!existing&&entries.size>=500) return fail(503)
    const entry:Entry=existing??{state:newConversation(),cursor:'',busy:false,expires:user.expires,profileVersion:user.profileVersion}
    if (entry.profileVersion!==user.profileVersion) {
      entry.state.pending=undefined
      entry.state.choices=[]
      entry.state.swap=undefined
      entry.profileVersion=user.profileVersion
      if (data.message) {entry.cursor='';return fail(409)}
    }
    if (data.message && !model) return fail(503)
    entry.busy=true
    entry.cursor=''
    entries.set(user.key,entry)
    const abort=new AbortController()
    const signal=AbortSignal.any([req.signal,abort.signal,AbortSignal.timeout(45000)])
    const encoder=new TextEncoder()
    const stream=new ReadableStream({
      async start(controller) {
        const emit=(event:Event)=>{
          if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event)+'\n'))
        }
        let tools:Awaited<ReturnType<Session['open']>>|undefined
        try {
          tools=await user.open(signal)
          await turn(entry.state,data.message,{model,tools,emit,signal,now,profileVersion:user.profileVersion})
          signal.throwIfAborted()
          entry.cursor=randomUUID()
          emit({type:'done',cursor:entry.cursor,model:!!model,checkout:tools.checkout,useHistory:entry.state.useHistory})
        } catch {
          if (!tools) rememberRestrictions(entry.state,data.message)
          entry.state.pending=undefined
          if (!tools) emit({type:'cart',cart:null})
          else emit({type:'text',text:'Connection interrupted. Check your cart before continuing.'})
        } finally {
          entry.busy=false
          if (!abort.signal.aborted) controller.close()
          await tools?.close().catch(()=>{})
        }
      },
      cancel(){abort.abort()},
    })
    return new Response(stream,{headers:{...headers,'Content-Type':'application/x-ndjson; charset=utf-8'}})
  }
}
