// R42 (bonus X3): shared helpers for group-order links. The token lives in the URL #fragment, which browsers never
// send to a server or in a Referer header; the page sends it to /api/group in a JSON body.
export const RETURN_KEY = 'twiggy-return'
export const GROUP_LINK_KEY = 'twiggy-group-link'
export const groupToken = (hash: string) => { const t = hash.replace(/^#/, ''); return /^[A-Za-z0-9_-]{43}$/.test(t) ? t : null }
/** Where to go after logging in: only a group link of the exact expected shape, never an arbitrary URL. */
export const returnPath = (v: string | null) => v && /^\/group#[A-Za-z0-9_-]{43}$/.test(v) ? v : null

/**
 * One call to /api/group. status 0 = no usable answer: the network failed, timeoutMs passed, or the body wasn't JSON
 * (a proxy's 502/504 page keeps its own status). Reads may pass a timeout; writes don't (a late write may still land).
 */
export async function groupCall<T>(body: Record<string, unknown>, timeoutMs?: number): Promise<{status: number, data: T & {error?: string, message?: string}}> {
  let status = 0
  try {
    const res = await fetch('/api/group', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), cache: 'no-store', redirect: 'error',
      ...(timeoutMs ? {signal: AbortSignal.timeout(timeoutMs)} : {})})
    status = res.status
    return {status, data: await res.json()}
  } catch {
    if (status >= 500) return {status, data: {error: 'UNAVAILABLE', message: 'Group orders aren’t available right now.'} as T & {error: string, message: string}}
    return {status: 0, data: {error: 'NETWORK', message: 'Couldn’t reach Twiggy. Check your connection and try again.'} as T & {error: string, message: string}}
  }
}

/** R43: how long a new link stays open, as the host picks it (the server accepts only these). */
export const LINK_MINUTES = [30, 60, 120, 180] as const
export type StoredLink = {url: string, token: string, expiresAt: string | null}
/** The host's link as kept in this tab: JSON since R43, a plain URL before. Anything else is ignored. */
export function readLink(raw: string | null): StoredLink | null {
  if (!raw) return null
  try {
    const v: unknown = JSON.parse(raw)
    if (v && typeof v === 'object') {
      const {url, expiresAt} = v as Record<string, unknown>
      const token = typeof url === 'string' ? groupToken(url.slice(url.indexOf('#'))) : null
      return token && typeof url === 'string' ? {url, token, expiresAt: typeof expiresAt === 'string' ? expiresAt : null} : null
    }
  } catch { /* the pre-R43 plain URL */ }
  const token = raw.includes('#') ? groupToken(raw.slice(raw.indexOf('#'))) : null
  return token ? {url: raw, token, expiresAt: null} : null
}
/** R59: this tab's stored host link, if it is still open; expired or unreadable links are ignored. */
export function liveLink(raw: string | null, now: number) {
  const link = readLink(raw)
  return link && (!link.expiresAt || Date.parse(link.expiresAt) > now) ? link : null
}
export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})
/** "Closes in 42 min" / "Closes in 1 h 5 min" / "Closing now". */
export function closesIn(expiresAt: string, now: number) {
  const left = Math.ceil((new Date(expiresAt).getTime() - now) / 60_000)
  if (!(left > 0)) return 'Closing now'
  return 'Closes in ' + (left >= 60 ? Math.floor(left / 60) + ' h' + (left % 60 ? ' ' + (left % 60) + ' min' : '') : left + ' min')
}
type Line = {name: string, by: readonly string[]}
/** What friends have added, for the host's feed: "Asha added Rava Upma". The host's own portions are left out. */
export const friendLines = (items: readonly Line[]) =>
  items.filter(i => i.by.length > 0).map(i => i.by.join(', ') + ' added ' + i.name)
