/**
 * R59: the Orders page. The signed-in person's own placed orders (tg_orders), newest first, each with the same
 * status, timeline and ETA as track_order (orderView), and whether it was a personal or a group order.
 *
 * - Only orders this person placed are listed: a friend who added dishes to someone else's group order does not see it
 *   (the host placed it). This list is not Genie's suggestion memory (the last five orders kept in chat state for
 *   "my usual"); that stays separate and is never shown here.
 * - A group order is one placed while the host's group link was open: the link closes when the order is placed
 *   (src/agent/chat.ts orderPlaced), so the link created before placement and closed within two minutes after it is
 *   that order's group. Who added what comes from that link's records (tg_group_items, tg_group_members); the host's
 *   own portions are what remains of each line. People appear as a display name, a letter and a tone, never an id.
 */
import {orderView} from './checkout.ts'
import type {OrderRecord, OrderView} from './checkout-types.ts'
import {distinctIcons} from './identity.ts'

export type GroupRecords = {
  members:readonly {userId:string, displayName:string}[]
  items:readonly {userId:string, displayName:string, dishId:string, quantity:number}[]
}
export type Person = {key:string, name:string, letter:string, tone:number, host:boolean, you:boolean}
export type OrderEntry = OrderView & {
  type:'personal'|'group'
  active:boolean
  group?:{people:Person[], added:Record<string, {key:string, quantity:number}[]>}
}
const TERMINAL = new Set(['DELIVERED', 'CANCELLED'])

export function orderEntry(o:OrderRecord, now:Date, me:{userId:string, name:string}, group:GroupRecords|null):OrderEntry {
  const view = orderView(o, now)
  const base = {...view, type:group ? 'group' as const : 'personal' as const, active:!TERMINAL.has(view.status)}
  if (!group) return base
  // Host first, then everyone who joined, then anyone who added a dish without a recorded join (older databases).
  const order:{userId:string, name:string}[] = [{userId:me.userId, name:me.name}]
  for (const p of [...group.members, ...group.items]) if (!order.some(q => q.userId === p.userId)) order.push({userId:p.userId, name:p.displayName})
  const icons = distinctIcons(order)
  const people:Person[] = order.map((p, i) => ({key:'p' + i, name:p.name, ...icons[i], host:i === 0, you:i === 0}))
  const keyOf = (userId:string) => people[order.findIndex(p => p.userId === userId)].key
  const added:Record<string, {key:string, quantity:number}[]> = {}
  for (const line of view.items) {
    const friends = group.items.filter(i => i.dishId === line.dish_id && i.userId !== me.userId)
    let left = line.quantity
    const rows:{key:string, quantity:number}[] = []
    for (const f of friends) {
      const q = Math.min(left, f.quantity)
      if (q > 0) { rows.push({key:keyOf(f.userId), quantity:q}); left -= q }
    }
    if (left > 0) rows.unshift({key:people[0].key, quantity:left})
    added[line.dish_id] = rows
  }
  return {...base, group:{people, added}}
}
