// In-memory GroupRepo test double (moved from group.node.test.ts in R59, shared with groupDiet.node.test.ts).
import type {GroupItem, GroupMember, GroupRecord, GroupRepo} from '../../src/domain/group.ts'

export function memoryGroups():GroupRepo & {rows:GroupRecord[], items_:Map<string, GroupItem[]>, members_:Map<string, GroupMember[]>} {
  const rows:GroupRecord[] = []
  const items_ = new Map<string, GroupItem[]>()
  const members_ = new Map<string, GroupMember[]>()
  const state_ = new Map<string, {baseline:Record<string, number>|null, cancelled:Date|null}>()
  return {rows, items_, members_,
    async members(d) { return (members_.get(d) ?? []).map(m => ({...m})) },
    async baseline(d) { return state_.get(d)?.baseline ?? null },
    async setBaseline(d, b) { state_.set(d, {...state_.get(d) ?? {cancelled:null}, baseline:{...b}}) },
    async cancel(d, at) { const r = rows.find(x => x.digest === d); if (r && !r.closedAt) r.closedAt = at; state_.set(d, {baseline:state_.get(d)?.baseline ?? null, cancelled:state_.get(d)?.cancelled ?? at}) },
    async cancelledAt(d) { return state_.get(d)?.cancelled ?? null },
    async clearItems(d) { items_.delete(d) },
    async join(d, m) {
      const list = members_.get(d) ?? []; members_.set(d, list)
      const hit = list.find(x => x.userId === m.userId)
      if (hit) hit.displayName = m.displayName; else list.push({...m})
    },
    async open(g) { for (const r of rows) if (r.hostUserId === g.hostUserId && !r.closedAt) r.closedAt = new Date(); rows.push({...g}) },
    async get(d) { return rows.find(r => r.digest === d) ?? null },
    async close(h, at) { for (const r of rows) if (r.hostUserId === h && !r.closedAt) r.closedAt = at },
    async items(d) { return (items_.get(d) ?? []).map(i => ({...i})) },
    async change(d, item, delta) {
      const list = items_.get(d) ?? []; items_.set(d, list)
      const hit = list.find(i => i.userId === item.userId && i.dishId === item.dishId)
      if (hit) { hit.quantity += delta; hit.displayName = item.displayName; if (hit.quantity <= 0) list.splice(list.indexOf(hit), 1) }
      else if (delta > 0) list.push({...item, quantity:delta})
    },
  }
}
