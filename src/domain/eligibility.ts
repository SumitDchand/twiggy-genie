/** Eligibility rules E1–E5 (types.ts §6). Pure; reasons returned in E1–E5 order. */
import { DIET_ALLOWS } from "./types.ts";
import type { BlockReason, Dish, Restaurant, UserContext } from "./types.ts";

export function dietAllows(diet: UserContext["diet"], dish: Dish): boolean {
  if (!DIET_ALLOWS[diet].includes(dish.veg_type)) return false;
  return diet !== "jain" || dish.jain_friendly === true;
}

/** R32: tag-based ordering applies only to a recognised, non-empty allergen list with no unrecognised labels. */
export function allergenTagsAcknowledged(user: UserContext): boolean {
  return user.allergenTagsAcknowledged === true && user.allergens.length > 0 && user.unrecognizedAllergens.length === 0;
}

export function blockReasons(
  user: UserContext,
  dish: Dish,
  restaurant: Restaurant,
  opts: { ignoreClosed?: boolean } = {},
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
  if (!dietAllows(user.diet, dish)) {
    const why = dish.veg_type === "veg" ? `${dish.id} is veg but not marked Jain-friendly` : `${dish.id} is ${dish.veg_type}`;
    out.push({ code: "DIET_CONFLICT", message: `${why}; diet is ${user.diet}` });
  }
  const matched = user.allergens.filter((a) => dish.allergens.includes(a));
  if (matched.length > 0) {
    out.push({ code: "ALLERGEN_CONFLICT", message: `${dish.id} lists ${matched.join(", ")}`, matched });
  } else if (user.allergens.length && !out.length && !allergenTagsAcknowledged(user)) {
    // Preserve more specific denials above. Neither an empty nor a disjoint list
    // establishes ingredient completeness or kitchen cross-contact controls. R32: an explicit, saved
    // acknowledgement of that limit allows a dish whose tags list none of the user's allergens.
    out.push({
      code: "UNSUPPORTED_ALLERGEN",
      message: "Ordering is unavailable with an allergy. Menu tags cannot verify all ingredients or kitchen cross-contact.",
    });
  }
  return out;
}
