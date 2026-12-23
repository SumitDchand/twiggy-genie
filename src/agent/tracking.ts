// R31 (G3): live order tracking pushed over Server-Sent Events.
// - One GET per watched order. The handler reads the order through the signed-in user's own tools (track_order over
//   the app's /mcp), so ownership is enforced by the same bearer and service checks as every other order read.
// - Status is derived from the order's timestamps on the server; this stream only re-reads it every few seconds and
//   pushes a frame when something changes. It ends at a terminal status, or closes itself before the function time
//   limit; EventSource then reconnects and gets a fresh snapshot (Vercel streaming guidance; see ARCHITECTURE.md §7).
// - Read-only. It never cancels, places or edits anything.
import type {Tools} from './contract.ts'

type Opened = Tools & {close():Promise<void>}
export type TrackingSession = {open:(signal:AbortSignal)=>Promise<Opened>}
interface Options {
  session:(request:Request,origin:string)=>Promise<TrackingSession|null>
  origin:string|undefined
  intervalMs?:number
  maxMs?:number
  pingMs?:number
  now?:()=>number
  sleep?:(ms:number,signal:AbortSignal)=>Promise<void>
}
export type TrackFrame = {
  order_id:string, status:string, cancellable:boolean, estimated_delivery_at:string|null,
  timeline:{status:string,at:string,reached:boolean}[],
}
const TERMINAL=new Set(['DELIVERED','CANCELLED'])
const orderId=/^[A-Za-z0-9_-]{1,100}$/
const record=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)
const wait=(ms:number,signal:AbortSignal)=>new Promise<void>(resolve=>{
  const timer=setTimeout(resolve,ms)
  signal.addEventListener('abort',()=>{clearTimeout(timer);resolve()},{once:true})
})

/** Only typed status fields leave the server; restaurant text and addresses are not streamed. */
export function trackFrame(data:unknown,id:string):TrackFrame|null {
  if (!record(data)||data.order_id!==id||typeof data.status!=='string'||typeof data.cancellable!=='boolean'||
      !Array.isArray(data.timeline)) return null
  const timeline=data.timeline.filter(record).map(t=>({status:String(t.status),at:String(t.at),reached:t.reached===true}))
  return {order_id:id,status:data.status,cancellable:data.cancellable,timeline,
    estimated_delivery_at:typeof data.estimated_delivery_at==='string'?data.estimated_delivery_at:null}
}

export function createTracking({session,origin,intervalMs=3000,maxMs=55000,pingMs=15000,now=Date.now,sleep=wait}:Options) {
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
  const fail=(status:number)=>new Response(null,{status,headers})
  return async (req:Request)=>{
    if (req.method!=='GET') return fail(405)
    if (!origin) return fail(503)
    const fetchSite=req.headers.get('sec-fetch-site')
    const requestOrigin=req.headers.get('origin')
    if ((fetchSite && fetchSite!=='same-origin') || (requestOrigin && requestOrigin!==origin)) return fail(403)
    const id=new URL(req.url).searchParams.get('order')
    if (!id||!orderId.test(id)) return fail(400)
    const user=await session(req,origin).catch(()=>undefined)
    if (user===undefined) return fail(503)
    if (!user) return fail(401)
    const abort=new AbortController()
    const signal=AbortSignal.any([req.signal,abort.signal])
    const encoder=new TextEncoder()
    const stream=new ReadableStream({
      async start(controller) {
        const write=(text:string)=>{if (!signal.aborted) controller.enqueue(encoder.encode(text))}
        const send=(event:string,data:unknown)=>write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n')
        let tools:Opened|undefined
        try {
          write('retry: 5000\n\n')
          tools=await user.open(signal)
          const started=now()
          let lastPing=started
          let last=''
          for (;;) {
            const result=await tools.call('track_order',{order_id:id})
            const frame=result.isError?null:trackFrame(result.data,id)
            if (!frame) {send('problem',{message:'This order is not available to track.'});break}
            const key=JSON.stringify([frame.status,frame.cancellable,frame.estimated_delivery_at])
            if (key!==last) {send('status',frame);last=key}
            if (TERMINAL.has(frame.status)) {send('end',{status:frame.status});break}
            // Close before the platform limit; the browser reconnects and receives a fresh snapshot.
            if (now()-started+intervalMs>=maxMs) break
            if (now()-lastPing>=pingMs) {write(': ping\n\n');lastPing=now()}
            await sleep(intervalMs,signal)
            if (signal.aborted) break
          }
        } catch {
          if (!signal.aborted) send('problem',{message:'Tracking was interrupted. Ask Genie to track the order.'})
        } finally {
          await tools?.close().catch(()=>{})
          try {controller.close()} catch {/* already closed by the client */}
        }
      },
      cancel(){abort.abort()},
    })
    return new Response(stream,{headers:{...headers,'Content-Type':'text/event-stream; charset=utf-8',
      'Connection':'keep-alive','X-Accel-Buffering':'no'}})
  }
}
