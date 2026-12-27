// R60: the client half of the pushed group cart (src/server/groupStream.ts). A guest's add reaches the host and every
// other open page in about a second, with nothing to click. Polling (live.ts startPolling) stays as the watchdog: it
// reads only while the stream has been silent for STREAM_STALE_MS, so a blocked or missing stream (an older server, a
// proxy that buffers) falls back to the R59 behaviour, never to a frozen cart.
import {pollDelay, pollOutcome, type PollOutcome} from './live.ts'

/** No frame (view or ping, every ≤ 10 s) for this long: the stream is treated as gone and polling resumes. */
export const STREAM_STALE_MS = 15_000
/** After this many failed connections in a row, stop trying: the polling alone carries on. */
export const STREAM_MAX_FAILURES = 4

export type StreamEnd = {outcome:PollOutcome | 'ended', status:number, message?:string}
type Frame = {event:string, data:string}

/** Split a text/event-stream buffer into complete frames and the unfinished rest. Comment lines (": ping") are frames with event "ping". */
export function frames(buffer:string):{done:Frame[], rest:string} {
  const done:Frame[] = []
  const parts = buffer.replace(/\r\n/g, '\n').split('\n\n')
  const rest = parts.pop() ?? ''
  for (const part of parts) {
    let event = 'message', data = ''
    for (const line of part.split('\n')) {
      if (line.startsWith(':')) event = 'ping'
      else if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trimStart()
    }
    done.push({event, data})
  }
  return {done, rest}
}

/**
 * One stream connection: calls onView for each view and onBeat for every frame, and resolves with how it ended.
 * 'ended': the server closed its window normally (reconnect at once). Anything else maps like a poll (pollOutcome).
 */
export async function readGroupStream<T>(token:string, onView:(view:T) => void, onBeat:() => void, signal:AbortSignal, call:typeof fetch = fetch):Promise<StreamEnd> {
  let res:Response
  try {
    res = await call('/api/group/stream', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({token}), cache:'no-store', redirect:'error', signal})
  } catch { return {outcome:'transient', status:0} }
  if (res.status !== 200 || !(res.headers.get('content-type') ?? '').startsWith('text/event-stream') || !res.body) {
    let message:string|undefined
    try { message = ((await res.json()) as {message?:string}).message } catch { /* not JSON */ }
    return {outcome:res.status === 200 ? 'transient' : pollOutcome(res.status), status:res.status, message}
  }
  const reader = res.body.getReader(), decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) return {outcome:'transient', status:0}
      buffer += decoder.decode(value, {stream:true})
      const parsed = frames(buffer)
      buffer = parsed.rest
      for (const f of parsed.done) {
        onBeat()
        if (f.event === 'view') onView(JSON.parse(f.data) as T)
        else if (f.event === 'end') return {outcome:'ended', status:200}
        else if (f.event === 'retry') return {outcome:'transient', status:0}
        else if (f.event === 'gone') {
          const g = JSON.parse(f.data) as {status:number, message?:string}
          return {outcome:pollOutcome(g.status), status:g.status, message:g.message}
        }
      }
    }
  } catch { return {outcome:'transient', status:0} }
  finally { reader.releaseLock?.() }
}

type Sleep = (ms:number) => Promise<void>
const realSleep:Sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Keep a stream open while the page is visible: reconnect at once after a normal end, back off after failures, stop
 * after STREAM_MAX_FAILURES or a definite answer (signed out, link gone: onSettled, where the caller's own poll shows it).
 * live() says whether a frame arrived within STREAM_STALE_MS: the caller's polling runs only when it is false.
 */
export function startStream(connect:(onBeat:() => void, signal:AbortSignal) => Promise<StreamEnd>, visible:() => boolean,
  onSettled:(end:StreamEnd) => void, now:() => number = Date.now, sleep:Sleep = realSleep) {
  let stopped = false, failures = 0, beat = -Infinity
  let current:AbortController|null = null
  const loop = async () => {
    while (!stopped) {
      if (!visible()) { await sleep(1000); continue }
      current = new AbortController()
      const end = await connect(() => { beat = now(); failures = 0 }, current.signal)
      current = null
      if (stopped) return
      if (end.outcome === 'ended') continue
      if (end.outcome === 'signedOut' || end.outcome === 'gone') { beat = -Infinity; stopped = true; onSettled(end); return }
      if (!visible()) continue
      beat = -Infinity
      if (++failures >= STREAM_MAX_FAILURES) { stopped = true; return }
      await sleep(pollDelay(failures))
    }
  }
  void loop()
  return {
    live:() => now() - beat < STREAM_STALE_MS,
    /** The tab was hidden: close the connection (the loop waits, then reopens when it is visible again). */
    pause:() => { beat = -Infinity; current?.abort() },
    stop:() => { stopped = true; current?.abort() },
  }
}
