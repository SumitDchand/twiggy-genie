// R58: the live group-order helpers (app/(genie)/group/live.ts), the cart-panel countdown and the profile icons.
import assert from 'node:assert/strict'
import test from 'node:test'
import {activity, addedBy, budgetReached, contributor, GROUP_POLL_MS, groupName, leftText, parseBudget, suggestedBudget} from '../../app/(genie)/group/live.ts'
import {distinctIcons, iconTone, ICON_TONES, initialOf} from '../../src/domain/identity.ts'
import type {GroupAdd, GroupPerson, GroupView} from '../../src/domain/group.ts'

const person = (key:string, name:string, extra:Partial<GroupPerson> = {}):GroupPerson =>
  ({key, name, host:false, you:false, letter:name[0], tone:1, portions:0, ...extra})
const adds = (p:GroupPerson, quantity:number):GroupAdd => ({key:p.key, name:p.name, host:p.host, quantity, letter:p.letter, tone:p.tone})
function view(people:GroupPerson[], lines:{id:string, name:string, added:GroupAdd[]}[], extra:Partial<GroupView> = {}):GroupView {
  const items = lines.map(l => ({dish_id:l.id, name:l.name, quantity:l.added.reduce((n, a) => n + a.quantity, 0), line_total:100, mine:0, by:[], added:l.added}))
  return {open:true, isHost:true, restaurant:'R', expiresAt:'2026-12-27T12:00:00.000Z', hostName:people[0]?.name ?? 'Host', participants:people, joined:true,
    menu:[], cart:{items, total:100 * items.length, version:1, budget:1000}, people:people.length - 1, ...extra}
}
const host = person('h', 'Sumit', {host:true, you:true}), tara = person('t', 'Tara', {tone:4}), aman = person('a', 'Aman')

test('both pages poll every 3 s', () => assert.equal(GROUP_POLL_MS, 3000))

test('activity: joins, adds and removals are attributed; the viewer’s own are marked you', () => {
  const before = view([host], [{id:'D1', name:'Dal', added:[adds(host, 1)]}])
  assert.deepEqual(activity(null, before), [], 'nothing on the first view')
  const after = view([host, tara], [{id:'D1', name:'Dal', added:[adds(host, 2), adds(tara, 1)]}, {id:'D2', name:'Roti', added:[adds(tara, 3)]}])
  const got = activity(before, after)
  assert.deepEqual(got.map(c => [c.kind, c.text, c.you, c.who?.key, c.dish]), [
    ['join', 'Tara joined the group order.', false, 't', undefined],
    ['add', 'You added Dal.', true, 'h', 'D1'],
    ['add', 'Tara added Dal.', false, 't', 'D1'],
    ['add', 'Tara added 3 × Roti.', false, 't', 'D2']])
  const later = view([host, tara], [{id:'D1', name:'Dal', added:[adds(host, 2)]}])
  assert.deepEqual(activity(after, later).map(c => c.text), ['Tara removed Dal.', 'Tara removed 3 × Roti.'])
  // A new link (different closing time) starts again instead of reporting the whole cart.
  assert.deepEqual(activity(after, {...later, expiresAt:'2026-12-27T13:00:00.000Z'}), [])
})

test('activity: a budget change is shared with everyone', () => {
  const a = view([host, tara], []), b = {...a, cart:{...a.cart, budget:2000}}
  assert.deepEqual(activity(a, b).map(c => [c.kind, c.text, c.you]), [['budget', 'You changed the budget to ₹2,000.', true]])
  const guest = (v:GroupView) => ({...v, isHost:false, participants:[{...host, you:false}, {...tara, you:true}]})
  assert.deepEqual(activity(guest(a), guest(b)).map(c => c.text), ['Sumit changed the budget to ₹2,000.'])
})

test('addedBy and contributor say who, never anything private', () => {
  const v = view([host, {...tara, portions:2}, aman], [{id:'D1', name:'Dal', added:[adds(host, 1), adds(tara, 2)]}])
  assert.equal(addedBy(v.cart.items[0], v), 'Added by you, Tara')
  const asGuest = {...v, participants:[{...host, you:false}, {...tara, you:true, portions:2}, aman]}
  assert.equal(addedBy(asGuest.cart.items[0], asGuest), 'Added by Sumit (host), you')
  assert.equal(contributor(asGuest, 't'), 'Tara (you) · added 2 items')
  assert.equal(contributor(v, 'h'), 'Sumit (you) · Host · added 0 items')
  assert.equal(contributor(v, 'nobody'), '')
})

test('budget: reached at or above the budget, never for an empty cart', () => {
  assert.equal(budgetReached(999, 1000), false, 'below')
  assert.equal(budgetReached(1000, 1000), true, 'at')
  assert.equal(budgetReached(1311, 1000), true, 'over')
  assert.equal(budgetReached(0, 0), false, 'empty cart')
  assert.equal(suggestedBudget(1311, 1000), 1500)
  assert.equal(suggestedBudget(1000, 1000), 1500)
})

test('budget: the inline field takes whole rupees above the current budget', () => {
  assert.deepEqual(parseBudget('2,000', 1000), {ok:true, amount:2000})
  assert.deepEqual(parseBudget(' ₹1500 ', 1000), {ok:true, amount:1500})
  for (const bad of ['', 'abc', '12.5', '-5', '99999999', '1e4'])
    assert.deepEqual(parseBudget(bad, 1000), {ok:false, message:'Enter a whole number of rupees, for example 2000.'}, bad)
  assert.deepEqual(parseBudget('1000', 1000), {ok:false, message:'Enter an amount above your current budget of ₹1,000.'})
  assert.deepEqual(parseBudget('800', 1000), {ok:false, message:'Enter an amount above your current budget of ₹1,000.'})
})

test('the group badge counts down', () => {
  const at = Date.UTC(2026, 11, 27, 7, 0), iso = (m:number) => new Date(at + m * 60_000).toISOString()
  assert.equal(leftText(iso(28), at), 'Active · 28 min left')
  assert.equal(leftText(iso(90), at), 'Active · 1 h 30 min left')
  assert.equal(leftText(iso(60), at), 'Active · 1 h left')
  assert.equal(leftText(iso(-1), at), 'Closing now')
})

test('profile icons: stable per account, automatic for new ones, distinct for a shared initial', () => {
  assert.equal(iconTone('user-42'), iconTone('user-42'), 'stable')
  for (const id of ['a', 'b', 'new-user-' + Date.now()]) assert.ok(iconTone(id) >= 0 && iconTone(id) < ICON_TONES)
  assert.deepEqual([initialOf('sumit'), initialOf('  émile'), initialOf(''), initialOf('😀 Joy')], ['S', 'É', '?', '😀'])
  // Nine people (the group maximum) all called S…, even with colliding ids: all tones differ.
  const crowd = Array.from({length:9}, (_, i) => ({userId:'same', name:'S' + i}))
  const icons = distinctIcons(crowd)
  assert.equal(new Set(icons.map(i => i.tone)).size, 9)
  // Different letters keep their own tone.
  const mixed = distinctIcons([{userId:'x', name:'Sam'}, {userId:'x', name:'Tara'}])
  assert.deepEqual(mixed.map(i => i.tone), [iconTone('x'), iconTone('x')])
})

test('the host’s group name comes from what they typed or their login, and never blocks the link', () => {
  assert.equal(groupName('asha_k'), 'Asha k')
  assert.equal(groupName('  Sumit  '), 'Sumit')
  assert.equal(groupName('r38ui_ab12cd'), 'R38ui ab12cd')
  assert.equal(groupName('a'.repeat(40)), 'A' + 'a'.repeat(29))
  for (const bad of ['', '___', '<script>', '-dash']) assert.equal(groupName(bad), '', bad)
})
