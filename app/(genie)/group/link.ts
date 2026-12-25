// R42 (bonus X3): shared helpers for group-order links. The token lives in the URL #fragment, which browsers never
// send to a server or in a Referer header; the page sends it to /api/group in a JSON body.
export const RETURN_KEY = 'twiggy-return'
export const GROUP_LINK_KEY = 'twiggy-group-link'
export const groupToken = (hash: string) => { const t = hash.replace(/^#/, ''); return /^[A-Za-z0-9_-]{43}$/.test(t) ? t : null }
/** Where to go after logging in: only a group link of the exact expected shape, never an arbitrary URL. */
export const returnPath = (v: string | null) => v && /^\/group#[A-Za-z0-9_-]{43}$/.test(v) ? v : null

export async function groupCall<T>(body: Record<string, unknown>): Promise<{status: number, data: T & {error?: string, message?: string}}> {
  try {
    const res = await fetch('/api/group', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), cache: 'no-store', redirect: 'error'})
    return {status: res.status, data: await res.json()}
  } catch {
    return {status: 0, data: {error: 'NETWORK', message: 'Couldn’t reach Twiggy. Check your connection and try again.'} as T & {error: string, message: string}}
  }
}
