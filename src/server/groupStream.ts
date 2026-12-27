// R60: the group cart, pushed. POST /api/group/stream {token} answers with a text/event-stream:
//   event: view   — the full group view (the same JSON as POST /api/group {action:'view'}), first at once and then
//                   whenever something another person can change has changed (a one-query stamp checked every second);
//   event: gone   — the link ended or was refused ({status, error, message}, the status /api/group would have used);
//   event: end    — this stream's window is over: reconnect (a function can't hold a connection open for ever);
//   event: retry  — a read failed: reconnect after a pause (the page's polling covers the gap).
//   ": ping"      — a comment every 10 s while nothing changed, so the page knows the stream is alive.
// POST, not EventSource: the token travels in the body, never in a URL that servers log. Read-only: it never changes
// a cart, places anything, or runs a Genie turn. Every rule of /api/group applies: same origin, JSON, signed in.
import type {GroupService} from '../domain/group.ts'
import {digestOf} from '../domain/group.ts'
import type {UserContext} from '../domain/types.ts'
import {failureClass} from './groupRoute.ts'

export const STREAM_WINDOW_MS = 25_000, STREAM_CHECK_MS = 1_000, STREAM_PING_MS = 10_000
const STATUS:Record<string, number> = {NOT_FOUND:404, CLOSED:410}

type Clock = {now:() => number, sleep:(ms:number, signal:AbortSignal) => Promise<void>}
const realClock:Clock = {
  now:() => Date.now(),
  sleep:(ms, signal) => new Promise(resolve => {
    const id = setTimeout(done, ms)
    function done() { clearTimeout(id); signal.removeEventListener('abort', done); resolve() }
    signal.addEventListener('abort', done, {once:true})
  }),
}
type Options = {
  origin:string|undefined
  user:(req:Request, site:string) => Promise<UserContext|null>
  service:GroupService|null
  stamp:((digest:string) => Promise<string|null>)|null
  clock?:Clock
  windowMs?:number, checkMs?:number, pingMs?:number
}

export function createGroupStream({origin, user, service, stamp, clock = realClock, windowMs = STREAM_WINDOW_MS, checkMs = STREAM_CHECK_MS, pingMs = STREAM_PING_MS}:Options) {
  const json = (status:number, body:unknown) => Response.json(body, {status, headers:{'cache-control':'no-store'}})
  const unavailable = () => json(503, {error:'UNAVAILABLE', message:'Group orders aren’t available right now.'})
  return async (req:Request) => {
    if (!origin || !service || !stamp) return unavailable()
    if (req.headers.get('origin') !== origin) return json(403, {error:'FORBIDDEN', message:'Cross-site request refused.'})
    if (!(req.headers.get('content-type') ?? '').startsWith('application/json')) return json(415, {error:'JSON', message:'Send JSON.'})
    let token:string
    try {
      const text = await req.text()
      if (text.length > 2000) return json(413, {error:'TOO_LARGE', message:'Request too large.'})
      const parsed:unknown = JSON.parse(text)
      const t = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>).token : undefined
      if (typeof t !== 'string' || !t) throw Error()
      token = t
    } catch { return json(400, {error:'JSON', message:'Malformed request.'}) }
    let me:UserContext|null
    try { me = await user(req, origin) } catch { return unavailable() }
    if (!me) return json(401, {error:'SIGNED_OUT', message:'Log in or sign up to join this group order.'})
    const who = me
    let first, last:string|null
    try {
      first = await service.view(token, who)
      if (!first.ok) return json(STATUS[first.error] ?? 400, {error:first.error, message:first.message})
      last = await stamp(digestOf(token))
    } catch (error) { console.error('group stream failed: ' + failureClass(error)); return unavailable() }
    const opened = first.value
    const digest = digestOf(token)
    const encoder = new TextEncoder()
    const stop = new AbortController()
    req.signal?.addEventListener('abort', () => stop.abort(), {once:true})
    const body = new ReadableStream<Uint8Array>({
      async start(out) {
        const write = (text:string) => { if (!stop.signal.aborted) out.enqueue(encoder.encode(text)) }
        const send = (event:string, data:unknown) => write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
        send('view', opened)
        const until = clock.now() + windowMs
        let quietSince = clock.now()
        try {
          while (!stop.signal.aborted && clock.now() < until) {
            await clock.sleep(checkMs, stop.signal)
            if (stop.signal.aborted) break
            const now = await stamp(digest)
            if (now !== last) {
              last = now
              const next = await service!.view(token, who)
              if (!next.ok) { send('gone', {status:STATUS[next.error] ?? 400, error:next.error, message:next.message}); break }
              send('view', next.value); quietSince = clock.now()
            } else if (clock.now() - quietSince >= pingMs) { write(': ping\n\n'); quietSince = clock.now() }
          }
          if (clock.now() >= until) send('end', {})
        } catch (error) {
          console.error('group stream failed: ' + failureClass(error))
          send('retry', {})
        } finally {
          try { out.close() } catch { /* already closed by the client leaving */ }
        }
      },
      cancel() { stop.abort() },
    })
    return new Response(body, {headers:{'content-type':'text/event-stream; charset=utf-8', 'cache-control':'no-store, no-transform', 'x-accel-buffering':'no'}})
  }
}
