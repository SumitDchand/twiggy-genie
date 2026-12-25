/**
 * R42 (bonus X3): group orders where friends add items from a shared link.
 *
 * The host opens a link for the restaurant already in their cart. Signed-in friends who open it see that
 * restaurant's menu and add dishes, which go into the HOST's cart through the normal add_to_cart code, so the host's
 * diet, allergen, open-restaurant and one-restaurant rules apply exactly as in chat. Each friend's own saved diet
 * and allergies are checked as well (a friend eats what they add). Only the host can check out, and only through the
 * usual review and "yes" in Genie: a link can never place, cancel or confirm an order.
 *
 * Limits: a link lasts 30 minutes to 3 hours (the host picks) and closes when the host places an order (R43);
 * one open link per host, at most 8 people besides the host, at most 10 portions per friend.
 * Tokens are random 256-bit values; only their SHA-256 digest is stored.
 */
import {createHash, randomBytes} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {dietAllows} from './eligibility.ts'
import {ALLERGEN_WORD, nameSuggests} from './nameHints.ts'
import type {CommerceService} from './commerce.ts'
import type {CartView, Dish, DishView, UserContext} from './types.ts'

export const GROUP_LIMITS = {HOURS: 3, FRIENDS: 8, PORTIONS: 10} as const
/** R48: version-race retries for a friend's removal (each re-reads the cart). */
const REMOVE_RETRIES = 4
/** R43: the host picks how long friends can add (an "order by" time, as in Uber Eats and DoorDash). */
export const GROUP_MINUTES = [30, 60, 120, 180] as const

export type GroupRecord = {digest: string, hostUserId: string, restaurantId: string, expiresAt: Date, closedAt: Date | null}
export type GroupItem = {userId: string, displayName: string, dishId: string, quantity: number}
export interface GroupRepo {
  /** Closes the host's open link (if any) and opens this one, atomically. */
  open(g: GroupRecord): Promise<void>
  get(digest: string): Promise<GroupRecord | null>
  close(hostUserId: string, at: Date): Promise<void>
  items(digest: string): Promise<GroupItem[]>
  /** Adds delta (±1) to a person's portions of a dish; a row at 0 is deleted. */
  change(digest: string, item: Omit<GroupItem, 'quantity'>, delta: number): Promise<void>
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
export type GroupView = {
  open: boolean, isHost: boolean, restaurant: string, expiresAt: string,
  menu: GroupDish[],
  cart: {items: {dish_id: string, name: string, quantity: number, line_total: number, mine: number, by: string[]}[], total: number},
  people: number,
}

export function createGroupService(repo: GroupRepo, commerce: CommerceService, now: () => Date = () => new Date()) {
  // Commerce locks and re-reads the host's CURRENT profile by id, so only the id is needed here.
  const host = (g: GroupRecord) => ({userId: g.hostUserId}) as UserContext
  const isOpen = (g: GroupRecord) => !g.closedAt && g.expiresAt.getTime() > now().getTime()

  async function load(token: unknown): Promise<GroupResult<GroupRecord>> {
    if (!validToken(token)) return fail('NOT_FOUND', 'This group link isn’t valid.')
    const g = await repo.get(digestOf(token))
    return g ? {ok: true, value: g} : fail('NOT_FOUND', 'This group link isn’t valid.')
  }

  async function create(me: UserContext, minutes: unknown = 180): Promise<GroupResult<{token: string, expiresAt: string, restaurant: string}>> {
    const span = GROUP_MINUTES.find(m => m === minutes) ?? 180
    const cart = await commerce.viewCart(me, {})
    if (!cart.ok) return fail('CART', 'Your cart couldn’t be read. Try again.')
    if (!cart.value.restaurant_id || !cart.value.items.length)
      return fail('EMPTY_CART', 'Add one dish first: the group orders from the restaurant in your cart.')
    const token = randomBytes(32).toString('base64url')
    const expiresAt = new Date(now().getTime() + span * 60_000)
    await repo.open({digest: digestOf(token), hostUserId: me.userId, restaurantId: cart.value.restaurant_id, expiresAt, closedAt: null})
    return {ok: true, value: {token, expiresAt: expiresAt.toISOString(), restaurant: plain(cart.value.restaurant_name ?? '')}}
  }

  async function view(token: unknown, me: UserContext): Promise<GroupResult<GroupView>> {
    const found = await load(token)
    if (!found.ok) return found
    const g = found.value
    const [menu, cart, items] = await Promise.all([
      commerce.getMenu(host(g), {restaurant_id: g.restaurantId}), commerce.viewCart(host(g), {}), repo.items(g.digest)])
    if (!menu.ok || !cart.ok) return fail('CART', 'The group order couldn’t be read. Try again.')
    const open = isOpen(g)
    const isHost = me.userId === g.hostUserId
    return {ok: true, value: {
      open, isHost, restaurant: plain(menu.value.restaurant.name), expiresAt: g.expiresAt.toISOString(),
      // The restaurant description is untrusted data and is never sent to this page.
      menu: menu.value.dishes.map(d => ({id: d.id, name: d.name, price: d.price, veg: d.veg_type, spice: d.spice_level,
        allergens: [...d.allergens], eta: d.eta_minutes, hint: groupHint(me, d),
        blocked: !menu.value.restaurant.is_open ? 'The restaurant is closed right now.' : !d.allowed ? 'Not available for this order (the host’s profile rules it out).' : isHost ? null : friendBlock(me, d)})),
      cart: shareCart(cart.value, items, me.userId),
      people: new Set(items.map(i => i.userId).filter(u => u !== g.hostUserId)).size,
    }}
  }

  async function add(token: unknown, me: UserContext, dishId: unknown, name: unknown): Promise<GroupResult<GroupView>> {
    const found = await load(token)
    if (!found.ok) return found
    const g = found.value
    if (!isOpen(g)) return fail('CLOSED', 'This group order is closed.')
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
      const friends = new Set(items.map(i => i.userId).filter(u => u !== g.hostUserId))
      if (!friends.has(me.userId) && friends.size >= GROUP_LIMITS.FRIENDS) return fail('LIMIT', 'This group already has ' + GROUP_LIMITS.FRIENDS + ' friends.')
      const mine = items.filter(i => i.userId === me.userId).reduce((n, i) => n + i.quantity, 0)
      if (mine >= GROUP_LIMITS.PORTIONS) return fail('LIMIT', 'You can add up to ' + GROUP_LIMITS.PORTIONS + ' portions to one group order.')
    }
    // The host's own rules (diet, allergens, open restaurant, one restaurant, line limit) are applied here.
    const added = await commerce.addToCart(host(g), {dish_id: dishId, quantity: 1, mode: 'add'})
    // R43: a cart race that outlasts commerce's own retry is CONFLICT (409, try again), not a refusal.
    if (!added.ok && added.error.code === 'CART_CONFLICT') return fail('CONFLICT', 'The cart changed at the same moment. Try again.')
    if (!added.ok) return fail('NOT_ALLOWED', added.error.code === 'DIFFERENT_RESTAURANT' ? 'The host’s cart now has another restaurant, so this link can’t add dishes.' :
      'This dish can’t be added for the host’s order.')
    await repo.change(g.digest, {userId: me.userId, displayName: name.trim(), dishId}, 1)
    return view(token, me)
  }

  async function remove(token: unknown, me: UserContext, dishId: unknown): Promise<GroupResult<GroupView>> {
    const found = await load(token)
    if (!found.ok) return found
    const g = found.value
    if (!isOpen(g)) return fail('CLOSED', 'This group order is closed.')
    const items = await repo.items(g.digest)
    const own = items.find(i => i.userId === me.userId && i.dishId === dishId)
    if (!own) return fail('NOT_YOURS', 'You can remove only dishes you added.')
    // R48 (idea 4): the decrement is a compare-and-set on the cart version, so two friends removing at the same
    // moment used to send one of them a 409. Like add (commerce retries), the server now re-reads and retries a
    // version race a few times; each try re-reads the latest quantity, so no removal is ever applied twice.
    for (let attempt = 0; ; attempt++) {
      const cart = await commerce.viewCart(host(g), {})
      if (!cart.ok) return fail('CART', 'The cart couldn’t be read. Try again.')
      const line = cart.value.items.find(i => i.dish_id === dishId)
      if (!line) break
      const set = await commerce.addToCart(host(g), {dish_id: own.dishId, quantity: line.quantity - 1, mode: 'set', expected_version: cart.value.version})
      if (set.ok) break
      if (set.error.code !== 'CART_CONFLICT' || attempt >= REMOVE_RETRIES) return fail('CONFLICT', 'The cart changed at the same moment. Try again.')
      await sleep(5 + Math.floor(Math.random() * 20 * (attempt + 1)))
    }
    await repo.change(g.digest, own, -1)
    return view(token, me)
  }

  async function close(me: UserContext) { await repo.close(me.userId, now()) }

  return {create, view, add, remove, close}
}

/** Cart lines with who added them. Portions beyond what friends added are the host's. */
export function shareCart(cart: CartView, items: readonly GroupItem[], me: string): GroupView['cart'] {
  return {
    total: cart.total,
    items: cart.items.map(l => {
      const here = items.filter(i => i.dishId === l.dish_id)
      return {dish_id: l.dish_id, name: l.name, quantity: l.quantity, line_total: l.line_total,
        mine: Math.min(l.quantity, here.filter(i => i.userId === me).reduce((n, i) => n + i.quantity, 0)),
        by: [...new Set(here.map(i => i.displayName))]}
    }),
  }
}
export type GroupService = ReturnType<typeof createGroupService>
