/**
 * S1 commerce service: search_restaurants, get_menu, add_to_cart, view_cart.
 * Policy lives here, not in the repo or the MCP adapter. Rules: types.ts §6 (contract s1-draft-1).
 * Identity always comes from the caller's resolved UserContext; writes re-read the LOCKED profile.
 */
import { BLOCK_REASON_CODES, LIMITS } from "./types.ts";
import type {
  ActiveRestrictions, BlockReasonCode, CartItemView, CartLine, CartView, CommerceReads, CommerceRepo,
  DishView, DomainError, DomainResult, Dish, GetMenuOutput, Restaurant, RestaurantSummary,
  SearchRestaurantsOutput, UserContext,
} from "./types.ts";
import { allergenNote, allergenTagsAcknowledged, blockReasons, dietAllows, guestDietWaived } from "./eligibility.ts";
import { nameSuggests } from "./nameHints.ts";
import { routeTo } from "./eta.ts";
import { normalizeCity } from "./profile.ts";
import { validateAddToCart, validateGetMenu, validateSearch, validateViewCart } from "./validate.ts";

const err = (code: DomainError["code"], message: string, details?: DomainError["details"]): { ok: false; error: DomainError } =>
  ({ ok: false, error: details ? { code, message, details } : { code, message } });

const active = (u: UserContext): ActiveRestrictions =>
  ({ diet: u.diet, allergens: [...u.allergens], unrecognized_allergens: [...u.unrecognizedAllergens],
    // R32: present only while it applies, so every other output is unchanged.
    ...(allergenTagsAcknowledged(u) ? { allergen_tags_acknowledged: true as const } : {}),
    ...(allergenNote(u) ? { allergen_note: allergenNote(u) } : {}) });

// R46: present only when the name suggests one of the user's allergens.
const hints = (u: UserContext, d: Dish) => {
  const found = u.unrecognizedAllergens.length ? [] : nameSuggests(u.allergens, d);
  return found.length ? { name_suggests: found } : {};
};

function dishView(u: UserContext, d: Dish, r: Restaurant, travel: number | null): DishView {
  const reasons = blockReasons(u, d, r);
  return {
    id: d.id, name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level,
    allergens: [...d.allergens], price: d.price, prep_minutes: d.prep_minutes, rating: d.rating,
    eta_minutes: travel === null ? null : d.prep_minutes + travel,
    allowed: reasons.length === 0, blocked_reasons: reasons, ...hints(u, d),
  };
}

const byRatingPriceId = (a: Dish, b: Dish) => b.rating - a.rating || a.price - b.price || (a.id < b.id ? -1 : 1);

export async function buildCartView(reads: CommerceReads, u: UserContext, version: number, lines: readonly CartLine[]): Promise<CartView> {
  const items: CartItemView[] = [];
  let restaurant: Restaurant | null = null;
  // R59: one read per restaurant per view (a cart is one restaurant, so this was one repeated read per line). The read
  // still goes through the same reads object, so a transaction still sees its own locked rows.
  const restaurants = new Map<string, Restaurant | null>();
  for (const line of [...lines].sort((a, b) => (a.dishId < b.dishId ? -1 : 1))) {
    const d = await reads.getDish(line.dishId);
    if (!d) continue; // seed is immutable; a vanished dish is dropped from the view
    if (!restaurants.has(d.restaurant_id)) restaurants.set(d.restaurant_id, await reads.getRestaurant(d.restaurant_id));
    const r = restaurants.get(d.restaurant_id) ?? null;
    if (!r) continue;
    restaurant ??= r;
    // R59: a line wholly added by group guests is held to their diets (checked when added), not the host's.
    const reasons = blockReasons(u, d, r, { quantity: line.quantity });
    const byGuests = !dietAllows(u.diet, d) && guestDietWaived(u, d, line.quantity);
    items.push({
      dish_id: d.id, name: d.name, quantity: line.quantity, unit_price: d.price, line_total: d.price * line.quantity,
      veg_type: d.veg_type, allergens: [...d.allergens], prep_minutes: d.prep_minutes,
      allowed: reasons.length === 0, blocked_reasons: reasons, ...hints(u, d), ...(byGuests ? { guest_diet: true as const } : {}),
    });
  }
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const route = restaurant ? routeTo(u.address, restaurant) : null;
  const codes = new Set<BlockReasonCode>(items.flatMap((i) => i.blocked_reasons.map((b) => b.code)));
  if (u.unrecognizedAllergens.length) codes.add("UNSUPPORTED_ALLERGEN");
  return {
    version,
    restaurant_id: restaurant?.id ?? null,
    restaurant_name: restaurant?.name ?? null,
    items,
    subtotal,
    total: subtotal,
    eta_minutes: items.length > 0 && route ? Math.max(...items.map((i) => i.prep_minutes)) + route.travel_minutes : null,
    delivery_address: u.address ? { label: u.address.label, source: u.address.source } : null,
    budget: u.budget,
    over_budget: subtotal > u.budget,
    above_2000: subtotal > LIMITS.REORDER_THRESHOLD_RUPEES,
    checkout_blocked: codes.size > 0,
    checkout_block_reasons: BLOCK_REASON_CODES.filter((c) => codes.has(c)),
    active_restrictions: active(u),
  };
}

type TxOutcome =
  | { kind: "error"; error: DomainError }
  | { kind: "saved" | "noop"; view: CartView }
  | { kind: "conflict" };

export function createCommerceService(repo: CommerceRepo) {
  // A previously resolved identity may carry stale restrictions. Keep reads on
  // the same connection while the current profile is locked, just as for edits.
  // R59: a shared lock where the repo offers one. Read-only calls only: every edit still takes lockProfile.
  function withProfile<T>(caller: UserContext, read: (user: UserContext, tx: CommerceReads) => Promise<DomainResult<T>>): Promise<DomainResult<T>> {
    return repo.transaction(async tx => {
      const user = await (tx.shareProfile ? tx.shareProfile(caller.userId) : tx.lockProfile(caller.userId));
      return user ? read(user, tx) : err("NOT_FOUND", "Profile no longer exists");
    });
  }

  async function searchRestaurants(caller: UserContext, input: unknown): Promise<DomainResult<SearchRestaurantsOutput>> {
    const v = validateSearch(input);
    if (!v.ok) return v;
    return withProfile<SearchRestaurantsOutput>(caller, async (user, tx) => {
      const q = v.value;
      const cityNorm = q.city === undefined ? { city: user.city, served: user.address !== null } : normalizeCity(q.city)!;
      const base = { city: cityNorm.city, restaurants: [] as RestaurantSummary[], active_restrictions: active(user) };
      if (user.unrecognizedAllergens.length) return { ok: true, value: { ...base, reason: "UNSUPPORTED_ALLERGEN" } };
      if (!cityNorm.served || user.address === null) return { ok: true, value: { ...base, reason: "CITY_NOT_SERVED" } };

      const tokens = (q.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const found: RestaurantSummary[] = [];
      for (const r of await tx.listRestaurants(q.cuisine ? { city: cityNorm.city, cuisine: q.cuisine } : { city: cityNorm.city })) {
        if (q.min_rating !== undefined && r.rating < q.min_rating) continue;
        if (!r.is_open && !q.include_closed) continue;
        const route = routeTo(user.address, r)!;
        const matching = (await tx.getDishes(r.id)).filter((d) => {
          const hay = `${d.name} ${r.name} ${r.cuisine}`.toLowerCase();
          if (tokens.some((t) => !hay.includes(t))) return false;
          if (q.veg_only && d.veg_type !== "veg") return false;
          if (q.max_price !== undefined && d.price > q.max_price) return false;
          if (q.min_spice !== undefined && d.spice_level < q.min_spice) return false;
          if (q.max_eta_minutes !== undefined && d.prep_minutes + route.travel_minutes > q.max_eta_minutes) return false;
          return blockReasons(user, d, r, { ignoreClosed: true }).length === 0;
        });
        if (matching.length === 0) continue;
        found.push({
          id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, rating: r.rating, price_band: r.price_band, is_open: r.is_open,
          distance_km: route.distance_km, travel_minutes: route.travel_minutes,
          eta_minutes: route.travel_minutes + Math.min(...matching.map((d) => d.prep_minutes)),
          // dishView re-applies E3, so a closed restaurant's dishes are never marked allowed (CX-03 note).
          top_dishes: [...matching].sort((a, b) => Number(!!hints(user, a).name_suggests) - Number(!!hints(user, b).name_suggests) || byRatingPriceId(a, b)).slice(0, LIMITS.MAX_TOP_DISHES).map((d) => dishView(user, d, r, route.travel_minutes)),
        });
      }
      found.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || (a.id < b.id ? -1 : 1));
      const restaurants = found.slice(0, LIMITS.MAX_SEARCH_RESULTS);
      return { ok: true, value: restaurants.length ? { ...base, restaurants } : { ...base, reason: "NO_MATCH" } };
    });
  }

  async function getMenu(caller: UserContext, input: unknown): Promise<DomainResult<GetMenuOutput>> {
    const v = validateGetMenu(input);
    if (!v.ok) return v;
    return withProfile<GetMenuOutput>(caller, async (user, tx) => {
      const r = await tx.getRestaurant(v.value.restaurant_id);
      if (!r) return err("NOT_FOUND", `Restaurant ${v.value.restaurant_id} not found`, { field: "restaurant_id" });
      const route = routeTo(user.address, r);
      return {
        ok: true,
        value: {
          restaurant_id: r.id,
          restaurant: {
            id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.price_band,
            is_open: r.is_open, open_hours: r.open_hours, description: r.description,
            distance_km: route?.distance_km ?? null, travel_minutes: route?.travel_minutes ?? null,
          },
          // R46: dishes whose name suggests one of the user's allergens go last (stable sort; menu order otherwise).
          dishes: (await tx.getDishes(r.id)).map((d) => dishView(user, d, r, route?.travel_minutes ?? null))
            .sort((a, b) => Number(!!a.name_suggests) - Number(!!b.name_suggests)),
          active_restrictions: active(user),
        },
      };
    });
  }

  async function viewCart(caller: UserContext, input: unknown = {}): Promise<DomainResult<CartView>> {
    const v = validateViewCart(input);
    if (!v.ok) return v;
    return withProfile<CartView>(caller, async (user, tx) => {
      const cart = await tx.getCart(user.userId);
      return { ok: true, value: await buildCartView(tx, user, cart.version, cart.lines) };
    });
  }

  /**
   * opts is internal (src/domain/group.ts only; the MCP adapter passes user and args): guestPortion marks this add as a
   * group guest's portion, already checked against the guest's own diet and allergens, so the host's diet (only) is
   * not applied to it. Every other rule, the host's allergens included, still is.
   */
  async function addToCart(user: UserContext, input: unknown, opts: { guestPortion?: boolean } = {}): Promise<DomainResult<CartView>> {
    const v = validateAddToCart(input);
    if (!v.ok) return v;
    const { dish_id, quantity, mode, expected_version } = v.value;
    const replace = "replace_dish_id" in v.value ? v.value.replace_dish_id : undefined;
    const removal = mode === "set" && quantity === 0;

    for (let attempt = 0; ; attempt++) {
      const outcome: TxOutcome = await repo.transaction(async (tx) => {
        // D5: profile → cart. Use the LOCKED profile, never the caller's possibly stale context.
        // Fail closed if the owner row is gone (CX-05 R4.4): no fallback, no mutation.
        const profile = await tx.lockProfile(user.userId);
        if (!profile) return { kind: "error", error: { code: "NOT_FOUND", message: "Profile not found; request a new token", details: { field: "profile" } } };
        const cart = await tx.lockCart(user.userId);
        // Compare the caller's snapshot AFTER waiting for the lock. saveCart's
        // CAS alone only protects the interval from this locked read to save.
        if (expected_version !== undefined && expected_version !== cart.version) return { kind: "conflict" };
        const dish = await tx.getDish(dish_id);
        if (!dish) return { kind: "error", error: { code: "NOT_FOUND", message: `Dish ${dish_id} not found`, details: { field: "dish_id" } } };
        // R34: a swap removes the replaced line in the same write, so no other reader ever sees both or neither.
        if (replace !== undefined && !cart.lines.some((l) => l.dishId === replace))
          return { kind: "error", error: { code: "NOT_FOUND", message: `Dish ${replace} is not in the cart`, details: { field: "replace_dish_id" } } };
        const kept = replace === undefined ? cart.lines : cart.lines.filter((l) => l.dishId !== replace);
        const existing = kept.find((l) => l.dishId === dish.id);

        if (removal) {
          if (!existing) return { kind: "noop", view: await buildCartView(tx, profile, cart.version, cart.lines) };
          const next = cart.lines.filter((l) => l.dishId !== dish.id);
          if (!(await tx.saveCart(user.userId, cart.version, next))) return { kind: "conflict" };
          return { kind: "saved", view: await buildCartView(tx, profile, cart.version + 1, next) };
        }

        const restaurant = await tx.getRestaurant(dish.restaurant_id);
        if (!restaurant) return { kind: "error", error: { code: "NOT_FOUND", message: `Restaurant ${dish.restaurant_id} not found` } };
        const newQty = mode === "add" ? (existing?.quantity ?? 0) + quantity : quantity;
        const reasons = blockReasons(profile, dish, restaurant, { quantity: newQty, guestPortion: opts.guestPortion && mode === "add" ? quantity : 0 });
        if (reasons.length > 0) {
          const first = reasons[0]!;
          const details: NonNullable<DomainError["details"]> = { blocked_reasons: reasons };
          if (first.code === "UNSUPPORTED_ALLERGEN" && profile.unrecognizedAllergens.length) details.unrecognized_allergens = [...profile.unrecognizedAllergens];
          return { kind: "error", error: { code: first.code, message: first.message, details } };
        }
        const cartRestaurants = new Set<string>();
        for (const l of kept) { const d = await tx.getDish(l.dishId); if (d) cartRestaurants.add(d.restaurant_id); }
        if (cartRestaurants.size > 0 && !cartRestaurants.has(dish.restaurant_id)) {
          const [held] = [...cartRestaurants];
          return { kind: "error", error: { code: "DIFFERENT_RESTAURANT", message: `Cart holds ${held}; ${dish.id} is from ${dish.restaurant_id}` } };
        }
        if (newQty > LIMITS.MAX_LINE_QUANTITY) {
          return { kind: "error", error: { code: "VALIDATION", message: `Line quantity would be ${newQty}; maximum is ${LIMITS.MAX_LINE_QUANTITY}`, details: { field: "quantity", reason: "LINE_LIMIT" } } };
        }
        const next = [...kept.filter((l) => l.dishId !== dish.id), { dishId: dish.id, quantity: newQty }];
        if (!(await tx.saveCart(user.userId, cart.version, next))) return { kind: "conflict" };
        return { kind: "saved", view: await buildCartView(tx, profile, cart.version + 1, next) };
      });

      if (outcome.kind === "error") return { ok: false, error: outcome.error };
      if (outcome.kind !== "conflict") return { ok: true, value: outcome.view };
      // Only an additive edit whose CAS definitely failed is retried (CX-02); sets/removals never are.
      if (mode === "add" && expected_version === undefined && attempt < LIMITS.MAX_ADD_RETRIES) continue;
      // D4 snapshot: read the current profile and cart together under the same lock order (CX-05 R4.4),
      // so blocked flags reflect the profile as it is now, not the caller's context.
      const fresh = await repo.transaction(async (tx) => {
        const p = await tx.lockProfile(user.userId);
        if (!p) return null; // CX-06: a vanished owner must not reach lockCart (no cart FK write)
        const c = await tx.lockCart(user.userId);
        return buildCartView(tx, p, c.version, c.lines);
      });
      const error: DomainError = { code: "CART_CONFLICT", message: "Cart changed. Review the latest cart before requesting another edit." };
      if (fresh) error.current_cart = fresh;
      return { ok: false, error };
    }
  }

  return { searchRestaurants, getMenu, addToCart, viewCart };
}

export type CommerceService = ReturnType<typeof createCommerceService>;
