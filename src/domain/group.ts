/**
 * R42 (bonus X3): group orders where friends add items from a shared link.
 *
 * The host opens a link for the restaurant already in their cart. Signed-in friends who open it see that
 * restaurant's menu and add dishes, which go into the HOST's cart through the normal add_to_cart code, so the host's
 * allergen, open-restaurant and one-restaurant rules apply exactly as in chat. Each friend's own saved diet and
 * allergies are checked as well (a friend eats what they add). R59: diet is each person's own: a friend's dish is held
 * to the friend's diet, not the host's (a non-veg friend can add an egg dish to a vegetarian host's order), while the
 * host's allergens still apply to every dish (guestDietWaived in eligibility.ts, guestPortions in db/postgres.ts). Only the host can check out, and only through the
 * usual review and "yes" in Genie: a link can never place, cancel or confirm an order.
 *
 * Limits: a link lasts 30 minutes to 3 hours (the host picks) and closes when the host places an order (R43);
 * one open link per host, at most 8 people besides the host, at most 10 portions per friend.
 * R58: people join with a display name (the host gives one too), everyone sees who has joined and who added each
 * dish (one letter-and-colour icon per person, src/domain/identity.ts), and the view carries the cart version and the
 * host's budget so both pages update without a manual refresh. The host can cancel the group early: the link stops
 * working everywhere, and the dishes added during the group come out of the cart while what was there before stays.
 * A closed link shows nothing of the host's cart any more.
 * Tokens are random 256-bit values; only their SHA-256 digest is stored.
 */
import {createHash, randomBytes} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {dietAllows} from './eligibility.ts'
import {ALLERGEN_WORD, nameSuggests} from './nameHints.ts'
import type {CommerceService} from './commerce.ts'
import {distinctIcons} from './identity.ts'
import type {CartView, Dish, DishView, UserContext} from './types.ts'

export const GROUP_LIMITS = {HOURS: 3, FRIENDS: 8, PORTIONS: 10} as const
/** R48: version-race retries for a friend's removal (each re-reads the cart). */
const REMOVE_RETRIES = 4
/** R43: the host picks how long friends can add (an "order by" time, as in Uber Eats and DoorDash). */
export const GROUP_MINUTES = [30, 60, 120, 180] as const

export type GroupRecord = {digest: string, hostUserId: string, restaurantId: string, expiresAt: Date, closedAt: Date | null}
export type GroupItem = {userId: string, displayName: string, dishId: string, quantity: number}
/** R58: a person who joined the link (the host too), in join order. */
export type GroupMember = {userId: string, displayName: string}
export interface GroupRepo {
  /** Closes the host's open link (if any) and opens this one, atomically. */
  open(g: GroupRecord): Promise<void>
  get(digest: string): Promise<GroupRecord | null>
  close(hostUserId: string, at: Date): Promise<void>
  items(digest: string): Promise<GroupItem[]>
  /** Adds delta (±1) to a person's portions of a dish; a row at 0 is deleted. */
  change(digest: string, item: Omit<GroupItem, 'quantity'>, delta: number): Promise<void>
  /** R58: people who joined, in join order (empty where src/db/groups.sql's members table isn't applied yet). */
  members(digest: string): Promise<GroupMember[]>
  /** R58: records a join, or a new display name for someone already in. */
  join(digest: string, member: GroupMember): Promise<void>
  /** R58: the host's cart when the link was made (dish → portions), or null where it wasn't recorded. */
  baseline(digest: string): Promise<Record<string, number> | null>
  setBaseline(digest: string, baseline: Record<string, number>): Promise<void>
  /** R58: the host cancelled (closes the link too); cancelledAt reads it back. */
  cancel(digest: string, at: Date): Promise<void>
  cancelledAt(digest: string): Promise<Date | null>
  /** R58: forgets who added what (after a cancel). */
  clearItems(digest: string): Promise<void>
}

export type GroupError = 'NOT_FOUND' | 'CLOSED' | 'EMPTY_CART' | 'NAME' | 'NOT_ALLOWED' | 'LIMIT' | 'NOT_YOURS' | 'CONFLICT' | 'CART'
export type GroupResult<T> = {ok: true, value: T} | {ok: false, error: GroupError, message: string}
const fail = <T>(error: GroupError, message: string): GroupResult<T> => ({ok: false, error, message})

export const digestOf = (token: string) => createHash('sha256').update(token).digest('hex')
export const validToken = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v)
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,29}$/u
const plain = (v: string) => /^[\p{L}\p{N} &'(),.-]{1,60}$/u.test(v) ? v : 'the restaurant'

/** Why a friend's own profile rules out a dish (null when it does not). Conservative, like the server's E4/E5. */
export function friendBlock(me: UserContext, dish: Pick<Dish, 'veg_type' | 'jain_friendly' | 'allergens'>): string | null {
  if (me.unrecognizedAllergens.length) return 'Your profile lists an allergy the menu can’t check, so adding is paused.'
  if (!dietAllows(me.diet, dish as Dish)) return 'Not in your diet.'
  const matched = me.allergens.filter(a => dish.allergens.includes(a))
  if (matched.length) return 'Lists ' + matched.join(', ').replaceAll('_', ' ') + ' (on your profile).'
  // R46 (D-17): a dish whose tags list none of the friend's allergens can be added; the page says tags can't
  // confirm every ingredient or cross-contact, and a dish whose name suggests one is labelled (groupHint).
  return null
}

/** R46: "Name suggests wheat" for the viewer's own allergens, or null. */
export function groupHint(me: UserContext, dish: Pick<Dish, 'name' | 'allergens'>): string | null {
  if (me.unrecognizedAllergens.length) return null
  const found = nameSuggests(me.allergens, dish)
  return found.length ? 'Name suggests ' + found.map(a => ALLERGEN_WORD[a]).join(', ') + ', though its tags don’t list it.' : null
}

export type GroupDish = {id: string, name: string, price: number, veg: DishView['veg_type'], spice: number,
  allergens: string[], eta: number | null, blocked: string | null, hint?: string | null}
/** R58: who added a line and how many portions, with their icon. The host's portions are what friends didn't add. */
export type GroupAdd = {key: string, name: string, host: boolean, quantity: number, letter: string, tone: number}
/** R58: a person in the group. key is an opaque handle for this link only (never a user id). */
export type GroupPerson = {key: string, name: string, host: boolean, you: boolean, letter: string, tone: number, portions: number}
export type GroupView = {
  open: boolean, isHost: boolean, restaurant: string, expiresAt: string,
  /** R58: the host's display name, the people in the group (host first) and whether the viewer has joined. */
  hostName: string, participants: GroupPerson[], joined: boolean,
  menu: GroupDish[],
  cart: {items: {dish_id: string, name: string, quantity: number, line_total: number, mine: number, by: string[], added: GroupAdd[]}[],
    total: number, version: number, budget: number},
  people: number,
}
const HOST_NAME = 'Host'
/** R58: an opaque, per-link handle for a person, so pages can match dishes to icons without seeing user ids. */
const handle = (digest: string, userId: string) => createHash('sha256').update(digest + ':' + userId).digest('base64url').slice(0, 12)
const CANCEL_RETRIES = 6

export function createGroupService(repo: GroupRepo, commerce: CommerceService, now: () => Date = () => new Date()) {
  // Commerce locks and re-reads the host's CURRENT profile by id, so only the id is needed here.
  const host = (g: GroupRecord) => ({userId: g.hostUserId}) as UserContext
  const isOpen = (g: GroupRecord) => !g.closedAt && g.expiresAt.getTime() > now().getTime()

  async function load(token: unknown): Promise<GroupResult<GroupRecord>> {
    if (!validToken(token)) return fail('NOT_FOUND', 'This group link isn’t valid.')
    const g = await repo.get(digestOf(token))
    return g ? {ok: true, value: g} : fail('NOT_FOUND', 'This group link isn’t valid.')
  }
  /** R58: a closed link says why and shows nothing else: the host's cart after a group is their own again. */
  async function closed(g: GroupRecord): Promise<GroupResult<never>> {
    return (await repo.cancelledAt(g.digest)) ? fail('CLOSED', 'The host cancelled this group order. This link no longer works.')
      : fail('CLOSED', 'This group order is closed: the host placed the order, closed the link, or it timed out.')
  }

  async function create(me: UserContext, minutes: unknown = 180, name?: unknown, keep: unknown = 'cart'): Promise<GroupResult<{token: string, expiresAt: string, restaurant: string}>> {
    const span = GROUP_MINUTES.find(m => m === minutes) ?? 180
    // R58: the host's display name for friends; optional (friends see "Host" without one).
    if (name !== undefined && (typeof name !== 'string' || !NAME.test(name.trim()))) return fail('NAME', 'Enter a first name or nickname (up to 30 letters or numbers).')
    const cart = await commerce.viewCart(me, {})
    if (!cart.ok) return fail('CART', 'Your cart couldn’t be read. Try again.')
    if (!cart.value.restaurant_id || !cart.value.items.length)
      return fail('EMPTY_CART', 'Add one dish first: the group orders from the restaurant in your cart.')
    const token = randomBytes(32).toString('base64url')
    const digest = digestOf(token)
    const expiresAt = new Date(now().getTime() + span * 60_000)
    await repo.open({digest, hostUserId: me.userId, restaurantId: cart.value.restaurant_id, expiresAt, closedAt: null})
    await repo.join(digest, {userId: me.userId, displayName: typeof name === 'string' ? name.trim() : HOST_NAME})
    // R58: what was in the cart before the group is the host's own and stays if the group is cancelled. keep "none"
    // is the host's own choice when the group started from an empty cart (the first dish already belongs to it).
    await repo.setBaseline(digest, keep === 'none' ? {} : Object.fromEntries(cart.value.items.map(i => [i.dish_id, i.quantity])))
    return {ok: true, value: {token, expiresAt: expiresAt.toISOString(), restaurant: plain(cart.value.restaurant_name ?? '')}}
  }

  async function view(token: unknown, me: UserContext): Promise<GroupResult<GroupView>> {
    const found = await load(token)
    if (!found.ok) return found
    const g = found.value
    if (!isOpen(g)) return closed(g)
    // R59: who-added-what is read BEFORE the cart, never alongside it. An add writes the cart first and its record
    // straight after, so records read first can only be older than the cart, never newer; read in parallel, a slow cart
    // read after a fresh add met records from before it and credited the new portion to the host for one poll.
    const [items, members] = await Promise.all([repo.items(g.digest), repo.members(g.digest)])
    const [menu, cart] = await Promise.all([commerce.getMenu(host(g), {restaurant_id: g.restaurantId}), commerce.viewCart(host(g), {})])
    if (!menu.ok || !cart.ok) return fail('CART', 'The group order couldn’t be read. Try again.')
    const isHost = me.userId === g.hostUserId
    const crowd = people(g, members, items)
    const hostName = members.find(m => m.userId === g.hostUserId)?.displayName ?? HOST_NAME
    const everyone = [{userId: g.hostUserId, displayName: hostName}, ...crowd]
    const icons = distinctIcons(everyone.map(p => ({userId: p.userId, name: p.displayName})))
    const shared = shareCart(cart.value, items, me.userId, {hostName, hostId: g.hostUserId, digest: g.digest,
      people: new Map(everyone.map((p, i) => [p.userId, {name: p.displayName, ...icons[i]}]))})
    const portionsOf = (key: string) => shared.items.reduce((n, l) => n + l.added.filter(a => a.key === key).reduce((m, a) => m + a.quantity, 0), 0)
    return {ok: true, value: {
      open: true, isHost, restaurant: plain(menu.value.restaurant.name), expiresAt: g.expiresAt.toISOString(),
      hostName, joined: isHost || crowd.some(p => p.userId === me.userId),
      // User ids never leave the server: only display names, icons, an opaque handle and who "you" are.
      participants: everyone.map((p, i) => {
        const key = handle(g.digest, p.userId)
        return {key, name: p.displayName, host: i === 0, you: p.userId === me.userId, ...icons[i], portions: portionsOf(key)}
      }),
      // The restaurant description is untrusted data and is never sent to this page.
      menu: menu.value.dishes.map(d => ({id: d.id, name: d.name, price: d.price, veg: d.veg_type, spice: d.spice_level,
        allergens: [...d.allergens], eta: d.eta_minutes, hint: groupHint(me, d),
        blocked: !menu.value.restaurant.is_open ? 'The restaurant is closed right now.' : isHost ? (d.allowed ? null : 'Not available for this order (the host’s profile rules it out).')
          : hostRules(d) ?? friendBlock(me, d)})),
      cart: {...shared, version: cart.value.version, budget: cart.value.budget},
      people: new Set(items.map(i => i.userId).filter(u => u !== g.hostUserId)).size,
    }}
  }

  /**
   * R59: what the host's profile still rules out for a guest's own dish. Diet is the guest's own (friendBlock); the
   * host's allergens, service area and an unsupported allergy still apply to the whole order.
   */
  function hostRules(d: Pick<DishView, 'blocked_reasons'>): string | null {
    const rest = d.blocked_reasons.filter(r => r.code !== 'DIET_CONFLICT' && r.code !== 'RESTAURANT_CLOSED')
    // Which rule is never said: a guest must not learn the host’s allergies or other profile details.
    return rest.length ? 'Not available for this order (the host’s profile rules it out).' : null
  }

  /** R58: friends in join order; anyone who added before the members table existed is listed after them. */
  function people(g: GroupRecord, members: readonly GroupMember[], items: readonly GroupItem[]): GroupMember[] {
    const list = members.filter(m => m.userId !== g.hostUserId)
    for (const i of items) if (i.userId !== g.hostUserId && !list.some(m => m.userId === i.userId)) list.push({userId: i.userId, displayName: i.displayName})
    return list
  }

  /** R58: a friend joins with a display name before adding (the host may rename themselves). Nothing is ordered. */
  async function join(token: unknown, me: UserContext, name: unknown): Promise<GroupResult<GroupView>> {
    const found = await load(token)
    if (!found.ok) return found
    const g = found.value
    if (!isOpen(g)) return closed(g)
    if (typeof name !== 'string' || !NAME.test(name.trim())) return fail('NAME', 'Enter a first name or nickname (up to 30 letters or numbers).')
    if (me.userId !== g.hostUserId) {
      const crowd = people(g, await repo.members(g.digest), await repo.items(g.digest))
      if (!crowd.some(p => p.userId === me.userId) && crowd.length >= GROUP_LIMITS.FRIENDS) return fail('LIMIT', 'This group already has ' + GROUP_LIMITS.FRIENDS + ' friends.')
    }
    await repo.join(g.digest, {userId: me.userId, displayName: name.trim()})
    return view(token, me)
  }

  async function add(token: unknown, me: UserContext, dishId: unknown, name: unknown): Promise<GroupResult<GroupView>> {
    const found = await load(token)
    if (!found.ok) return found
    const g = found.value
    if (!isOpen(g)) return closed(g)
    if (typeof name !== 'string' || !NAME.test(name.trim())) return fail('NAME', 'Enter a first name or nickname (up to 30 letters or numbers).')
    if (typeof dishId !== 'string' || !/^D\d{4}$/.test(dishId)) return fail('NOT_ALLOWED', 'That dish isn’t on this menu.')
    const menu = await commerce.getMenu(host(g), {restaurant_id: g.restaurantId})
    if (!menu.ok) return fail('CART', 'The menu couldn’t be read. Try again.')
    const dish = menu.value.dishes.find(d => d.id === dishId)
    if (!dish) return fail('NOT_ALLOWED', 'That dish isn’t on this menu.')
    if (me.userId !== g.hostUserId) {
      const why = friendBlock(me, dish)
      if (why) return fail('NOT_ALLOWED', why)
      const items = await repo.items(g.digest)
      // R58: people who joined without adding count towards the limit too.
      const friends = new Set(people(g, await repo.members(g.digest), items).map(p => p.userId))
      if (!friends.has(me.userId) && friends.size >= GROUP_LIMITS.FRIENDS) return fail('LIMIT', 'This group already has ' + GROUP_LIMITS.FRIENDS + ' friends.')
      const mine = items.filter(i => i.userId === me.userId).reduce((n, i) => n + i.quantity, 0)
      if (mine >= GROUP_LIMITS.PORTIONS) return fail('LIMIT', 'You can add up to ' + GROUP_LIMITS.PORTIONS + ' portions to one group order.')
    }
    // The host's own rules (allergens, open restaurant, service area, one restaurant, line limit) are applied here, and
    // the host's diet too for the host's own adds. R59: a guest's portion was checked against the guest's own diet above.
    const added = await commerce.addToCart(host(g), {dish_id: dishId, quantity: 1, mode: 'add'}, {guestPortion: me.userId !== g.hostUserId})
    // R43: a cart race that outlasts commerce's own retry is CONFLICT (409, try again), not a refusal.
    if (!added.ok && added.error.code === 'CART_CONFLICT') return fail('CONFLICT', 'The cart changed at the same moment. Try again.')
    if (!added.ok) return fail('NOT_ALLOWED', added.error.code === 'DIFFERENT_RESTAURANT' ? 'The host’s cart now has another restaurant, so this link can’t add dishes.' :
      'This dish can’t be added for the host’s order.')
    // R59: record who added it immediately after the cart write (the closed-link check now follows), so no view can see
    // the new portion without its record for longer than one write.
    const mineNow = {userId: me.userId, displayName: name.trim(), dishId}
    await repo.change(g.digest, mineNow, 1)
    // R58: the host may have cancelled or closed the link while this add ran: take the portion back out, record nothing.
    const after = await repo.get(g.digest)
    if (!after || !isOpen(after)) {
      await decrement(g, dishId)
      await repo.change(g.digest, mineNow, -1)
      return closed(after ?? g)
    }
    if (me.userId !== g.hostUserId) await repo.join(g.digest, {userId: me.userId, displayName: name.trim()})
    return view(token, me)
  }

  /** One portion out of the host's cart, as a compare-and-set on the cart version with a few retries. */
  async function decrement(g: GroupRecord, dishId: string): Promise<boolean> {
    for (let attempt = 0; ; attempt++) {
      const cart = await commerce.viewCart(host(g), {})
      if (!cart.ok) return false
      const line = cart.value.items.find(i => i.dish_id === dishId)
      if (!line) return true
      const set = await commerce.addToCart(host(g), {dish_id: dishId, quantity: line.quantity - 1, mode: 'set', expected_version: cart.value.version})
      if (set.ok) return true
      if (set.error.code !== 'CART_CONFLICT' || attempt >= REMOVE_RETRIES) return false
      await sleep(5 + Math.floor(Math.random() * 20 * (attempt + 1)))
    }
  }

  async function remove(token: unknown, me: UserContext, dishId: unknown): Promise<GroupResult<GroupView>> {
    const found = await load(token)
    if (!found.ok) return found
    const g = found.value
    if (!isOpen(g)) return closed(g)
    const items = await repo.items(g.digest)
    const own = items.find(i => i.userId === me.userId && i.dishId === dishId)
    if (!own) return fail('NOT_YOURS', 'You can remove only dishes you added.')
    // R48 (idea 4): the decrement is a compare-and-set on the cart version, so two friends removing at the same
    // moment used to send one of them a 409. Like add (commerce retries), the server now re-reads and retries a
    // version race a few times; each try re-reads the latest quantity, so no removal is ever applied twice.
    if (!await decrement(g, own.dishId)) return fail('CONFLICT', 'The cart changed at the same moment. Try again.')
    await repo.change(g.digest, own, -1)
    return view(token, me)
  }

  /**
   * R58: the host ends the group early. The link is closed first (from then on every view, join, add and remove of it
   * fails, wherever it was shared), then each dish goes back to what the host had before the group: dishes added since
   * come out, dishes from before stay (never more than are there now). Without a recorded baseline only friends'
   * recorded portions come out, since the host's own can't be told apart. Nothing is ordered or charged.
   */
  async function cancel(token: unknown, me: UserContext): Promise<GroupResult<{cancelled: true, removed: number, kept: number}>> {
    const found = await load(token)
    if (!found.ok) return found
    const g = found.value
    if (me.userId !== g.hostUserId) return fail('NOT_YOURS', 'Only the host can cancel the group order.')
    if (!isOpen(g)) return closed(g)
    await repo.cancel(g.digest, now())
    const [baseline, items] = await Promise.all([repo.baseline(g.digest), repo.items(g.digest)])
    const friends = new Map<string, number>()
    for (const i of items) friends.set(i.dishId, (friends.get(i.dishId) ?? 0) + i.quantity)
    for (let attempt = 0; ; attempt++) {
      const cart = await commerce.viewCart(host(g), {})
      if (!cart.ok) return fail('CART', 'Your cart couldn’t be read. The link is already closed; try again to clear the group’s dishes.')
      const changes = cart.value.items.map(l => ({dish: l.dish_id, from: l.quantity,
        to: baseline ? Math.min(l.quantity, baseline[l.dish_id] ?? 0) : Math.max(0, l.quantity - (friends.get(l.dish_id) ?? 0))}))
        .filter(c => c.to !== c.from)
      let version = cart.value.version, raced = false
      for (const c of changes) {
        const set = await commerce.addToCart(host(g), {dish_id: c.dish, quantity: c.to, mode: 'set', expected_version: version})
        if (!set.ok) { raced = true; break }
        version = set.value.version
      }
      if (!raced) {
        await repo.clearItems(g.digest)
        const kept = cart.value.items.reduce((n, l) => n + Math.min(l.quantity, baseline ? baseline[l.dish_id] ?? 0 : l.quantity - (friends.get(l.dish_id) ?? 0)), 0)
        return {ok: true, value: {cancelled: true, removed: changes.reduce((n, c) => n + c.from - c.to, 0), kept: Math.max(0, kept)}}
      }
      if (attempt >= CANCEL_RETRIES) return fail('CONFLICT', 'The cart changed at the same moment. The link is already closed; try again to clear the group’s dishes.')
      await sleep(5 + Math.floor(Math.random() * 20 * (attempt + 1)))
    }
  }

  async function close(me: UserContext) { await repo.close(me.userId, now()) }

  return {create, view, join, add, remove, cancel, close}
}

type Who = {name: string, letter: string, tone: number}
/** Cart lines with who added them. Portions beyond what friends added are the host's. */
export function shareCart(cart: CartView, items: readonly GroupItem[], me: string,
  who: {hostName?: string, hostId?: string, digest?: string, people?: ReadonlyMap<string, Who>} = {}): Pick<GroupView['cart'], 'items' | 'total'> {
  const person = (userId: string, fallback: string): Who => who.people?.get(userId) ?? {name: fallback, letter: [...fallback][0]?.toLocaleUpperCase() ?? '?', tone: 0}
  const keyOf = (userId: string) => who.digest ? handle(who.digest, userId) : userId
  return {
    total: cart.total,
    items: cart.items.map(l => {
      const here = items.filter(i => i.dishId === l.dish_id)
      // R58: per-person portions, capped at the line (a friend's row can outlive a host's own decrease).
      const added: GroupAdd[] = []
      let left = l.quantity
      for (const i of here) {
        const q = Math.min(left, i.quantity)
        if (q <= 0) continue
        left -= q
        const p = person(i.userId, i.displayName)
        const hit = added.find(a => a.key === keyOf(i.userId))
        if (hit) hit.quantity += q
        else added.push({key: keyOf(i.userId), name: p.name, host: !!who.hostId && i.userId === who.hostId, quantity: q, letter: p.letter, tone: p.tone})
      }
      if (left > 0) {
        // The host's portions (added in Genie or on the group page) are one entry, listed first.
        const h = person(who.hostId ?? '', who.hostName ?? HOST_NAME)
        const own = added.findIndex(a => a.key === keyOf(who.hostId ?? ''))
        if (own >= 0) { const [mine] = added.splice(own, 1); mine.quantity += left; mine.host = true; added.unshift(mine) }
        else added.unshift({key: keyOf(who.hostId ?? ''), name: h.name, host: true, quantity: left, letter: h.letter, tone: h.tone})
      }
      return {dish_id: l.dish_id, name: l.name, quantity: l.quantity, line_total: l.line_total,
        mine: Math.min(l.quantity, here.filter(i => i.userId === me).reduce((n, i) => n + i.quantity, 0)),
        by: [...new Set(here.map(i => person(i.userId, i.displayName).name))], added}
    }),
  }
}
export type GroupService = ReturnType<typeof createGroupService>
