// R59: GET /api/orders, the Orders page's list. Read-only and same-origin, for the signed-in person only: their own
// placed orders with status, timeline and order type (src/domain/orders.ts). It never places, changes or cancels
// anything; live status for one order still streams from /api/track.
import {orderEntry, type OrderEntry} from '../domain/orders.ts'
import type {StoredOrder} from '../db/orders.ts'

type Options = {
  origin:string|undefined
  /** Ordering (checkout) is switched on; without it there are no orders to list. */
  checkout:boolean
  account:(req:Request, site:string) => Promise<{userId:string, name:string}|null>
  list:(userId:string) => Promise<StoredOrder[]>
  now?:() => Date
}

export function createOrdersRoute({origin, checkout, account, list, now = () => new Date()}:Options) {
  const headers = {'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'}
  const json = (status:number, body:unknown) => Response.json(body, {status, headers})
  return async (req:Request) => {
    if (req.method !== 'GET') return json(405, {error:'METHOD'})
    if (!origin) return json(503, {error:'UNAVAILABLE'})
    const site = req.headers.get('sec-fetch-site'), from = req.headers.get('origin')
    if ((site && site !== 'same-origin') || (from && from !== origin)) return json(403, {error:'FORBIDDEN'})
    let me:{userId:string, name:string}|null
    try { me = await account(req, origin) } catch { return json(503, {error:'UNAVAILABLE'}) }
    if (!me) return json(401, {error:'SIGNED_OUT'})
    if (!checkout) return json(200, {checkout:false, orders:[]})
    try {
      const at = now()
      const orders:OrderEntry[] = (await list(me.userId)).filter(o => o.record.userId === me.userId)
        .map(o => orderEntry(o.record, at, me, o.group))
      return json(200, {checkout:true, orders})
    } catch { return json(503, {error:'UNAVAILABLE'}) }
  }
}
