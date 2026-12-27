/** Eligibility rules E1–E5 (types.ts §6). Pure; reasons returned in E1–E5 order. */
import { DIET_ALLOWS } from "./types.ts";
import type { BlockReason, Dish, Restaurant, UserContext } from "./types.ts";

export function dietAllows(diet: UserContext["diet"], dish: Dish): boolean {
  if (!DIET_ALLOWS[diet].includes(dish.veg_type)) return false;
  return diet !== "jain" || dish.jain_friendly === true;
}

/** R46 (D-17, owner rule): a recognised, non-empty allergen list with no unrecognised labels is checked against menu
 *  tags. A dish whose tags list one is blocked; any other dish is allowed, and every client shows the tag limit. */
export function tagRuleApplies(user: UserContext): boolean {
  return user.allergens.length > 0 && user.unrecognizedAllergens.length === 0;
}

/** R32, kept by R46: the saved "don't ask me in each chat" consent. It only skips Genie's once-per-chat question. */
export function allergenTagsAcknowledged(user: UserContext): boolean {
  return user.allergenTagsAcknowledged === true && tagRuleApplies(user);
}

/** R46: the one-line risk note shown with every dish list, cart, preview and consent question for a tag-rule user. */
export function allergenNote(user: UserContext): string | undefined {
  if (!tagRuleApplies(user)) return undefined;
  return "Dishes whose menu tags list " + user.allergens.join(", ") + " are blocked. Tags can't confirm every ingredient " +
    "or kitchen cross-contact, so an allowed dish may still contain an allergen.";
}

/**
 * R59: a cart line outside the host's diet is allowed only when group guests added every portion of it (each checked
 * against the guest's own diet when added). quantity: the line's portions; extra: a guest portion being added now.
 * Without a quantity (menus, search) the host's own diet always applies.
 */
export function guestDietWaived(user: UserContext, dish: Dish, quantity: number | undefined, extra = 0): boolean {
  if (quantity === undefined || quantity < 1) return false;
  const guests = user.guestPortions?.[dish.id] ?? 0;
  return Number.isSafeInteger(guests) && guests >= 0 && guests + extra >= quantity;
}

export function blockReasons(
  user: UserContext,
  dish: Dish,
  restaurant: Restaurant,
  opts: { ignoreClosed?: boolean; quantity?: number; guestPortion?: number } = {},
): BlockReason[] {
  const out: BlockReason[] = [];
  if (user.unrecognizedAllergens.length > 0) {
    out.push({
      code: "UNSUPPORTED_ALLERGEN",
      message: "The catalog cannot evaluate: " + user.unrecognizedAllergens.join(", "),
      matched: [...user.unrecognizedAllergens],
    });
  }
  if (user.address === null || restaurant.city !== user.city) {
    out.push({ code: "OUT_OF_SERVICE_AREA", message: `${restaurant.id} is in ${restaurant.city}; delivery city is ${user.city}` });
  }
  if (!restaurant.is_open && !opts.ignoreClosed) {
    out.push({ code: "RESTAURANT_CLOSED", message: `${restaurant.id} is closed` });
  }
  if (!dietAllows(user.diet, dish) && !guestDietWaived(user, dish, opts.quantity, opts.guestPortion)) {
    const why = dish.veg_type === "veg" ? `${dish.id} is veg but not marked Jain-friendly` : `${dish.id} is ${dish.veg_type}`;
    out.push({ code: "DIET_CONFLICT", message: `${why}; diet is ${user.diet}` });
  }
  const matched = user.allergens.filter((a) => dish.allergens.includes(a));
  if (matched.length > 0) {
    out.push({ code: "ALLERGEN_CONFLICT", message: `${dish.id} lists ${matched.join(", ")}`, matched });
  }
  // R46 (D-17): a dish whose tags list none of the user's allergens is not blocked. That is not proof of safety:
  // allergenNote() travels with every result, and Genie asks once per chat before adding such a dish.
  return out;
}
