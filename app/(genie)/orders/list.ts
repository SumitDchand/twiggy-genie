// R59: the Orders page's pure helpers (client-safe: types only from the server modules). The list itself comes from
// GET /api/orders (src/server/ordersRoute.ts): the signed-in person's own placed orders, never Genie's suggestion memory.
import type {OrderEntry} from '../../../src/domain/orders.ts'

export type OrderFilter = 'all'|'personal'|'group'
export const ORDER_FILTERS:readonly {key:OrderFilter, label:string}[] = [
  {key:'all', label:'All orders'}, {key:'personal', label:'Personal'}, {key:'group', label:'Group'},
]
/** Re-read while the page is visible, so an active order's status and the list stay current without a refresh. */
export const ORDERS_POLL_MS = 20_000

export function filterOrders(orders:readonly OrderEntry[], filter:OrderFilter) {
  const shown = filter === 'all' ? orders : orders.filter(o => o.type === filter)
  return {active:shown.filter(o => o.active), past:shown.filter(o => !o.active)}
}

const plural = (n:number, one:string, many:string) => n + ' ' + (n === 1 ? one : many)
/** One line under the heading, for example "2 active · 5 past". */
export function summaryLine(active:number, past:number) {
  if (!active && !past) return 'No orders yet'
  return [active && plural(active, 'active', 'active'), past && plural(past, 'past order', 'past orders')].filter(Boolean).join(' · ')
}

/** The order to open: the ?order= one when it is in the list, else the newest active one, else the newest. */
export function pickOrder(orders:readonly OrderEntry[], wanted:string|null) {
  return orders.find(o => o.order_id === wanted) ?? orders.find(o => o.active) ?? orders[0] ?? null
}

export const portions = (o:OrderEntry) => o.items.reduce((n, i) => n + i.quantity, 0)

/** "2 × Paneer Tikka, 1 × Naan" shortened to the first two dishes and a count of the rest. */
export function itemsLine(o:OrderEntry) {
  const head = o.items.slice(0, 2).map(i => i.quantity + ' × ' + i.name).join(', ')
  return o.items.length > 2 ? head + ' +' + (o.items.length - 2) + ' more' : head
}

/** Who added a group order line, for example "You 1 · Aman 2"; empty for a personal order. */
export function addedLine(o:OrderEntry, dishId:string) {
  if (!o.group) return ''
  return (o.group.added[dishId] ?? []).map(a => {
    const p = o.group!.people.find(q => q.key === a.key)
    return (p?.you ? 'You' : p?.name ?? 'Someone') + ' ' + a.quantity
  }).join(' · ')
}

/** R65: the line under the Orders heading, for example "3 past orders • Simulated, no real payment or delivery". */
export function headLine(active:number, past:number) {
  return summaryLine(active, past) + ' • Simulated, no real payment or delivery'
}

/** R65: how many orders each filter shows, for its label ("All orders (3)"). */
export function filterCounts(orders:readonly OrderEntry[]):Record<OrderFilter, number> {
  return {all:orders.length, personal:orders.filter(o => o.type === 'personal').length, group:orders.filter(o => o.type === 'group').length}
}

/** R65: dates as the Orders page shows them, "27 Dec, 17:20" (24-hour, the browser's time zone). */
export function shortWhen(iso:string|null) {
  return iso && Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleString('en-IN', {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', hour12:false}) : ''
}

/**
 * R65 (D-43): what Reorder puts back in the cart. A personal order: every line. A group order: only the portions
 * the host added; friends' dishes were checked against their own diets, so they are not re-added to the host's cart.
 * Genie adds each line as an exact command, so every diet, allergy, menu, opening-time and portion check still runs.
 */
export function reorderLines(o:OrderEntry):{dish_id:string, name:string, quantity:number}[] {
  if (!o.group) return o.items.map(i => ({dish_id:i.dish_id, name:i.name, quantity:i.quantity}))
  const you = o.group.people.find(p => p.you)?.key
  return o.items.flatMap(i => {
    const quantity = (o.group!.added[i.dish_id] ?? []).filter(a => a.key === you).reduce((n, a) => n + a.quantity, 0)
    return quantity > 0 ? [{dish_id:i.dish_id, name:i.name, quantity}] : []
  })
}
