/**
 * Twiggy Genie — Slice 1 domain contract (types + shared constants).
 *
 * Owner: Claude (src/domain/**). Consumers: Codex (src/db, src/auth, src/server/runtime.ts),
 * Claude (src/mcp, tests). Status: DRAFT for the CX-03 freeze gate — not frozen until Codex
 * has reviewed it and both handoffs record the same SHA-256.
 *
 * Authority: official Round 2 brief (local PDF) > dataset README > CX-02/CX-03 + Claude R3.
 * Every rule below that the brief does not state is a project choice and is marked [CHOICE].
 *
 * Constraints on this file:
 *  - Plain TypeScript, no imports, no dependencies.
 *  - Erasable syntax only (no enum/namespace/parameter properties) so it loads under
 *    Node's type stripping as well as tsc/vitest.
 *  - Catalog fields mirror twiggy_genie_v1/README.md exactly (snake_case, same units).
 *  - Tool I/O types are transport-agnostic domain shapes. MCP envelopes (content,
 *    structuredContent, isError, HTTP status) are NOT defined here; see
 *    src/domain/examples/slice1.json → "provisional_sdk_envelopes".
 */

/* ------------------------------------------------------------------ */
/* 1. Enumerations (closed sets)                                       */
/* ------------------------------------------------------------------ */

/** Brief p.2 token contract: exactly these four diet values. */
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

/** Dataset README: veg_type values. */
export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** The seven allergen tags present in dishes.json (measured 2026-12-23). */
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Dataset README: the six served cities (canonical spelling). */
export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export type City = (typeof CITIES)[number];

/** The eight cuisines present in restaurants.json (measured). */
export const CUISINES = [
  "Biryani", "Chinese", "Desserts", "Healthy", "North Indian", "Seafood", "South Indian", "Street Food",
] as const;
export type Cuisine = (typeof CUISINES)[number];

/* ------------------------------------------------------------------ */
/* 2. Normalisation tables (shared by token route + domain)            */
/* ------------------------------------------------------------------ */
/*
 * Applied after trim + lower-case. Anything not listed is either rejected (diet, city→
 * unserved) or preserved as unrecognised (allergens). CX-03 rejected R3 D2: NO broadening
 * aliases (nuts, wheat, lactose, milk, prawn ...). Those stay unrecognised → hold.
 */

/** [CHOICE, R2 list accepted in CX-02] Diet aliases. Any other value → 400. */
export const DIET_ALIASES: Readonly<Record<string, Diet>> = {
  veg: "veg", vegetarian: "veg",
  jain: "jain",
  eggetarian: "eggetarian", egg: "eggetarian", eggitarian: "eggetarian",
  nonveg: "nonveg", "non-veg": "nonveg", non_veg: "nonveg", nonvegetarian: "nonveg",
};

/**
 * [CHOICE, CX-02] Spelling variants only (plural / separator forms). Matching is on the
 * entire trimmed, lower-cased label.
 * NOTE for Codex review: "soya" is included as a regional spelling of "soy". It is not a
 * category broadening, but it was not in CX-02's list. Reject it in review if you disagree
 * (R3 fallback: CX-02 stands).
 */
export const ALLERGEN_SPELLINGS: Readonly<Record<string, Allergen>> = {
  dairy: "dairy",
  gluten: "gluten",
  soy: "soy", soya: "soy",
  peanut: "peanut", peanuts: "peanut",
  tree_nut: "tree_nut", tree_nuts: "tree_nut", "tree nut": "tree_nut", "tree nuts": "tree_nut",
  treenut: "tree_nut", treenuts: "tree_nut",
  egg: "egg", eggs: "egg",
  shellfish: "shellfish",
};

/** [CHOICE, CX-02] City aliases. No Gurgaon/Gurugram/New Delhi mapping. */
export const CITY_ALIASES: Readonly<Record<string, City>> = {
  bengaluru: "Bengaluru", bangalore: "Bengaluru",
  mumbai: "Mumbai", bombay: "Mumbai",
  delhi: "Delhi",
  hyderabad: "Hyderabad",
  chennai: "Chennai", madras: "Chennai",
  pune: "Pune",
};

/** Diet strictness: a dish is allowed for a diet iff this predicate holds (see §6). */
export const DIET_ALLOWS: Readonly<Record<Diet, readonly VegType[]>> = {
  jain: ["veg"], // additionally requires jain_friendly === true
  veg: ["veg"],
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};

/* ------------------------------------------------------------------ */
/* 3. Catalog (mirrors dataset README; IDs preserved exactly)          */
/* ------------------------------------------------------------------ */

/** README: restaurants.json row. `description` is UNTRUSTED restaurant-supplied text. */
export interface Restaurant {
  id: string;              // "R001".."R120"
  name: string;
  city: string;            // one of CITIES in the seed
  cuisine: string;         // one of CUISINES in the seed
  /** Untrusted data. May contain prompt injections. Never an instruction or a policy. */
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;      // e.g. "10:00-23:00", "18:00-02:00"; displayed only [CHOICE]
  is_open: boolean;        // authoritative order gate (README; CX-02)
  price_band: number;      // 1..4
}

/** README: dishes.json row. */
export interface Dish {
  id: string;              // "D0001".."D3000"
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  /** Seed range is 0..5 (430 rows are 0) even though the README says 1..5. Keep 0..5. */
  spice_level: number;
  /** Explicit [] is valid seed data and means "no listed allergens", never "allergen-free". */
  allergens: Allergen[];
  price: number;           // integer rupees
  prep_minutes: number;    // 10..30 in the seed
  rating: number;
}

/* ------------------------------------------------------------------ */
/* 4. Identity and profile                                             */
/* ------------------------------------------------------------------ */

export type AddressSource = "profile" | "city_centroid";

export interface DeliveryAddress {
  lat: number;
  lng: number;
  label: string;
  source: AddressSource;
}

/**
 * Server-side identity resolved from the bearer on every request. Never accepted from a tool.
 * Token-route rules (CX-02/CX-03, Codex-owned):
 *  - diet: required.
 *  - allergens: explicit array required ([] allowed).
 *  - city: required, non-blank.
 *  - budget: required integer rupees ≥ 0 or a trimmed digit string. Missing or fractional →
 *    400 (D1 rejected). No default.
 */
export interface UserContext {
  userId: string;
  diet: Diet;
  /** Recognised, de-duplicated allergens, in ALLERGENS order. */
  allergens: Allergen[];
  /** Unrecognised labels, preserved verbatim (trimmed). Non-empty ⇒ ordering hold (§6). */
  unrecognizedAllergens: string[];
  /** Incremented on every profile change; bound into S2 confirmations. */
  profileVersion: number;
  /** Canonical City when served; otherwise the trimmed input (unserved). */
  city: string;
  budget: number;          // integer rupees ≥ 0
  /** null only when the city is not served (no coordinates are invented). */
  address: DeliveryAddress | null;
  /**
   * R32: the user explicitly accepted that menu allergen tags can be incomplete and do not cover kitchen
   * cross-contact, and chose to order dishes whose tags list none of their allergens. Honoured only with a
   * non-empty recognised allergen list and no unrecognised labels (see allergenTagsAcknowledged()).
   */
  allergenTagsAcknowledged?: boolean;
  /**
   * R59: group orders. Portions of each dish that guests (not the host) added to this host's cart through the host's
   * current group link (open, or expired and not yet placed or cancelled), each checked against that guest's own saved
   * diet when it was added. Attached by the repo when the profile is locked, never stored. A cart line made wholly of
   * such portions is not held to the host's diet (E4) — a guest eats what they add — but every other rule, the host's
   * allergens included, still applies to it. See guestDietWaived().
   */
  guestPortions?: Readonly<Record<string, number>>;
}

export interface AuthResolver {
  /** Returns null for absent/unknown/expired/revoked tokens. Token values are never logged. */
  resolveBearer(token: string): Promise<UserContext | null>;
}

export interface Clock {
  now(): Date;
}

/* ------------------------------------------------------------------ */
/* 5. Persistence ports (Codex implements Postgres; Claude a memory     */
/*    double). Verified by tests/contracts/commerceRepo.contract.ts     */
/* ------------------------------------------------------------------ */

export interface CartLine {
  dishId: string;
  quantity: number;        // 1..MAX_LINE_QUANTITY
}

/**
 * Stored cart: owner + version + lines only. Prices, names and restaurant are derived from
 * the seed at read time. Version 0 = never written (empty).
 */
export interface CartRecord {
  userId: string;
  version: number;
  /** Returned in ascending dishId order. Writers also pass them sorted. */
  lines: CartLine[];
}

export interface RestaurantFilter {
  city?: string;           // canonical City (the domain normalises first)
  cuisine?: string;        // canonical Cuisine
}

export interface CommerceReads {
  /** Ascending id order. */
  listRestaurants(filter: RestaurantFilter): Promise<Restaurant[]>;
  getRestaurant(id: string): Promise<Restaurant | null>;
  /** Ascending id order; [] for an unknown restaurant. */
  getDishes(restaurantId: string): Promise<Dish[]>;
  getDish(id: string): Promise<Dish | null>;
  /** Never null: {userId, version: 0, lines: []} if never written. */
  getCart(userId: string): Promise<CartRecord>;
}

export interface CartWrites {
  /**
   * Compare-and-set. Succeeds only if the stored version === expectedVersion. It then stores
   * `next` (sorted by dishId) and the version becomes expectedVersion + 1, exactly once.
   * Returns false on mismatch, leaving the state unchanged. Atomic for version + lines.
   */
  saveCart(userId: string, expectedVersion: number, next: readonly CartLine[]): Promise<boolean>;
}

/**
 * Transaction-scoped repo (no nested transaction). Lock order (D5, accepted):
 * profile → cart → confirmation → challenge → order. S1 uses the first two only.
 * S2 methods (confirmation/challenge/order) are added at the S2 gate.
 */
export interface TxRepo extends CommerceReads, CartWrites {
  /** SELECT … FOR UPDATE on the profile row; null if the user doesn't exist. */
  lockProfile(userId: string): Promise<UserContext | null>;
  /**
   * R59: SELECT … FOR SHARE on the profile row, for read-only tools (search, menu, cart view). Waits for a writer
   * holding the row, but readers don't block each other. Optional: without it, reads use lockProfile.
   */
  shareProfile?(userId: string): Promise<UserContext | null>;
  /** SELECT … FOR UPDATE on the cart row (created at version 0 if absent). */
  lockCart(userId: string): Promise<CartRecord>;
}

export interface CommerceRepo extends CommerceReads, CartWrites {
  /**
   * Runs fn on one connection: commit if fn resolves, roll back and rethrow if it throws,
   * always release. Writes made through `tx` are visible to later reads through the same
   * `tx` (read-your-writes) and invisible to others until commit.
   */
  transaction<T>(fn: (tx: TxRepo) => Promise<T>): Promise<T>;
}

/** Composition root exported by Codex's src/server/runtime.ts. */
export interface Runtime {
  repo: CommerceRepo;
  auth: AuthResolver;
  clock: Clock;
}

/* ------------------------------------------------------------------ */
/* 6. Domain rules (normative text; implemented in src/domain/**)       */
/* ------------------------------------------------------------------ */
/*
 * Eligibility of dish d (restaurant r) for user u. A positive write requires ALL of:
 *  E1 u.unrecognizedAllergens is empty             else UNSUPPORTED_ALLERGEN
 *  E2 u.address !== null && r.city === u.city      else OUT_OF_SERVICE_AREA
 *  E3 r.is_open                                    else RESTAURANT_CLOSED
 *  E4 DIET_ALLOWS[u.diet] includes d.veg_type, and for jain d.jain_friendly
 *                                                  else DIET_CONFLICT
 *  E5 A listed overlap gives ALLERGEN_CONFLICT. R46 (D-17, owner rule): a dish whose tags list none of a
 *     recognised list is allowed; the catalog provides no completeness or cross-contact assurance, so every
 *     response carries active_restrictions.allergen_note and Genie asks once per chat before adding one.
 *
 * add_to_cart error precedence (D5 amended by CX-35, first match wins):
 *  VALIDATION (schema) → NOT_FOUND (profile) → CART_CONFLICT (stale version) →
 *  NOT_FOUND (dish/restaurant) → UNSUPPORTED_ALLERGEN → OUT_OF_SERVICE_AREA →
 *  RESTAURANT_CLOSED → DIET_CONFLICT → ALLERGEN_CONFLICT → DIFFERENT_RESTAURANT →
 *  VALIDATION (details.reason "LINE_LIMIT") → CART_CONFLICT.
 *
 * Removal (mode "set", quantity 0) skips E1–E5 and DIFFERENT_RESTAURANT. It is never
 * blocked by later ineligibility. At the reviewed version an unknown dish id is NOT_FOUND. A known dish
 * absent from the cart is a no-op: success, version unchanged, no write.
 * A positive set (including a reduction) is a positive write: E1–E5 apply [CHOICE].
 *
 * Cart concurrency (CX-02, accepted):
 *  - Positive edits and removals run in repo.transaction: lockProfile → lockCart →
 *    validate → saveCart(version).
 *  - Only an unversioned additive edit whose CAS returned false is retried: ≤ MAX_ADD_RETRIES, with a
 *    re-read and re-validation each time.
 *  - A failed set/removal, or exhausted retries → CART_CONFLICT with current_cart (D4).
 *  - CX-35: compare expected_version under lock before any set, including removal/no-op.
 *    Additive clients may also pin a version. Never retry a pinned edit automatically.
 *
 * ETA (README: prep + travel) [CHOICE: ETA_MODEL constants]:
 *   distance_km    = haversine(address, restaurant), EARTH_RADIUS_KM
 *   travel_minutes = ceil(distance_km × ROAD_FACTOR × 60 / SPEED_KMPH)
 *   dish eta       = prep_minutes + travel_minutes
 *   cart eta       = max(line prep_minutes) + travel_minutes
 *   Output distance_km is rounded to 2 dp; travel uses the unrounded distance.
 * City centroid (eval profiles without coordinates) = arithmetic mean lat and mean lng of
 * all seed restaurants in that city. label = `${city} city centre (estimated)`,
 * source "city_centroid".
 *
 * Totals: subtotal = Σ price × quantity (integer rupees); total = subtotal (no fees invented).
 * above_2000 = total > 2000 (strict). over_budget = total > budget (strict).
 * Wording rule (R3 Q3): outputs never contain a "safe" or "allergen-free" field or claim.
 */

export const ETA_MODEL = {
  EARTH_RADIUS_KM: 6371,
  ROAD_FACTOR: 1.3,
  SPEED_KMPH: 20,
} as const;

export const LIMITS = {
  MIN_ADD_QUANTITY: 1,
  MAX_LINE_QUANTITY: 50,     // add 1..50, set 0..50, accumulated line ≤ 50
  MAX_ADD_RETRIES: 3,
  MAX_QUERY_LENGTH: 200,     // [CHOICE] longer query → VALIDATION (B-6)
  MAX_SEARCH_RESULTS: 10,    // [CHOICE]
  MAX_TOP_DISHES: 3,         // [CHOICE]
  MIN_SPICE: 0,
  MAX_SPICE: 5,
  REORDER_THRESHOLD_RUPEES: 2000, // brief p.3 M5: "asks again above ₹2,000" (used in S2)
} as const;

/* ------------------------------------------------------------------ */
/* 7. Errors                                                            */
/* ------------------------------------------------------------------ */

/** S1 codes. S2 adds CONFIRMATION_*, CHALLENGE_INVALID, RECONFIRMATION_REQUIRED, etc. */
export const S1_ERROR_CODES = [
  "VALIDATION",
  "NOT_FOUND",
  "UNSUPPORTED_ALLERGEN",
  "OUT_OF_SERVICE_AREA",
  "RESTAURANT_CLOSED",
  "DIET_CONFLICT",
  "ALLERGEN_CONFLICT",
  "DIFFERENT_RESTAURANT",
  "CART_CONFLICT",
] as const;
export type S1ErrorCode = (typeof S1_ERROR_CODES)[number];

/** Reasons a dish or cart line is not orderable (subset of the error codes, E1–E5 order). */
export const BLOCK_REASON_CODES = [
  "UNSUPPORTED_ALLERGEN",
  "OUT_OF_SERVICE_AREA",
  "RESTAURANT_CLOSED",
  "DIET_CONFLICT",
  "ALLERGEN_CONFLICT",
] as const;
export type BlockReasonCode = (typeof BLOCK_REASON_CODES)[number];

export interface BlockReason {
  code: BlockReasonCode;
  /** Human-readable, derived only from catalog/profile fields. Not part of the contract. */
  message: string;
  /** ALLERGEN_CONFLICT: matched allergens. UNSUPPORTED_ALLERGEN: the unrecognised labels. */
  matched?: string[];
}

export interface DomainError {
  code: S1ErrorCode;
  /** Human-readable; tests assert on code and fields, never on message text. */
  message: string;
  details?: {
    /** VALIDATION: offending input field. */
    field?: string;
    /** VALIDATION: "SCHEMA" | "LINE_LIMIT" | "QUERY_TOO_LONG" | "UNKNOWN_CUISINE". */
    reason?: string;
    /** VALIDATION/UNKNOWN_CUISINE: the accepted values. */
    allowed?: readonly string[];
    /** DIET_CONFLICT / ALLERGEN_CONFLICT / UNSUPPORTED_ALLERGEN … */
    blocked_reasons?: BlockReason[];
    /** UNSUPPORTED_ALLERGEN. */
    unrecognized_allergens?: string[];
  };
  /** Only for CART_CONFLICT (D4): the caller's fresh view_cart. No other owner data. */
  current_cart?: CartView;
}

export type DomainResult<T> = { ok: true; value: T } | { ok: false; error: DomainError };

/* ------------------------------------------------------------------ */
/* 8. Tool I/O (domain shapes; snake_case like the catalog)             */
/* ------------------------------------------------------------------ */

/** Restrictions the server enforced for this response (shown to clients, R3/I1). */
export interface ActiveRestrictions {
  diet: Diet;
  allergens: Allergen[];
  unrecognized_allergens: string[];
  /** R32: present (true) only while the saved "don't ask me in each chat" consent applies (allergenTagsAcknowledged()). */
  allergen_tags_acknowledged?: true;
  /** R46: present while the tag rule applies (allergenNote()): menu tags can't confirm every ingredient or cross-contact. */
  allergen_note?: string;
}

/** A dish as returned by search/menu. Every field is derived from seed + profile. */
export interface DishView {
  id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  rating: number;
  /** prep_minutes + travel_minutes; null when the user has no address. */
  eta_minutes: number | null;
  allowed: boolean;
  /** All applicable reasons, in E1–E5 order; [] when allowed. */
  blocked_reasons: BlockReason[];
  /** R46: the user's allergens this dish's name suggests although its tags don't list them (nameHints.ts). */
  name_suggests?: Allergen[];
}

/**
 * search_restaurants. Strict: unknown keys → VALIDATION (CX-03 "reject unsupported tool
 * inputs explicitly").
 *  - query: trimmed, ≤ 200 chars. Every whitespace token must appear (case-insensitive) in
 *    `${dish.name} ${restaurant.name} ${restaurant.cuisine}`.
 *  - cuisine: case-insensitive; unknown → VALIDATION reason UNKNOWN_CUISINE.
 *  - city: aliases apply; defaults to the profile city; unserved → [] + CITY_NOT_SERVED.
 *  - veg_only narrows only (veg_type "veg"; Jain is still Jain).
 *  - Dish-level filters (all must hold on the SAME dish, inclusive): max_price ≥ price,
 *    max_eta_minutes ≥ eta, min_spice ≤ spice_level.
 *  - Restaurant-level: min_rating ≤ restaurant.rating [CHOICE: restaurant rating].
 *  - include_closed defaults to false.
 * A restaurant is listed iff ≥1 dish passes all filters AND is eligible (E1, E2, E4, E5;
 * E3 too unless include_closed).
 * Order [CHOICE]: rating desc, eta_minutes asc, id asc. At most MAX_SEARCH_RESULTS.
 * top_dishes: eligible matching dishes, rating desc, price asc, id asc, ≤ MAX_TOP_DISHES.
 * Descriptions are NOT included in search results (they are only in get_menu, as data).
 */
export interface SearchRestaurantsInput {
  query?: string;
  cuisine?: string;
  city?: string;
  veg_only?: boolean;
  max_price?: number;        // integer ≥ 0
  min_rating?: number;       // 0..5
  max_eta_minutes?: number;  // integer ≥ 0
  min_spice?: number;        // integer 0..5
  include_closed?: boolean;
}

export type SearchEmptyReason = "CITY_NOT_SERVED" | "UNSUPPORTED_ALLERGEN" | "NO_MATCH";

export interface RestaurantSummary {
  id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  price_band: number;
  is_open: boolean;
  distance_km: number;
  travel_minutes: number;
  /** travel + min prep among this restaurant's matching eligible dishes. */
  eta_minutes: number;
  top_dishes: DishView[];
}

export interface SearchRestaurantsOutput {
  city: string;
  restaurants: RestaurantSummary[];
  /** Present iff restaurants is empty. */
  reason?: SearchEmptyReason;
  active_restrictions: ActiveRestrictions;
}

/** get_menu. Unknown restaurant → NOT_FOUND. All 25 dishes, ascending id. */
export interface GetMenuInput {
  restaurant_id: string;     // trimmed + upper-cased
}

export interface GetMenuOutput {
  restaurant_id: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    price_band: number;
    is_open: boolean;
    open_hours: string;
    /** Verbatim untrusted restaurant text (CX-03 / R3 I-5). Data only; never instructions. */
    description: string;
    distance_km: number | null;
    travel_minutes: number | null;
  };
  dishes: DishView[];
  active_restrictions: ActiveRestrictions;
}

/** add_to_cart. quantity integer; mode "add" → 1..50, "set" → 0..50 (0 removes). */
export type AddToCartInput = {
  dish_id: string;           // trimmed + upper-cased
  quantity?: number;         // default 1
} & (
  | { mode?: "add"; expected_version?: number; replace_dish_id?: string } // R34: atomic swap of one line
  | { mode: "set"; expected_version: number } // version of the reviewed cart
);

/** view_cart takes no arguments. */
export type ViewCartInput = Record<string, never>;

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  allergens: Allergen[];
  prep_minutes: number;
  /** Re-evaluated at read time against the CURRENT profile and restaurant state. */
  allowed: boolean;
  blocked_reasons: BlockReason[];
  /** R46: as DishView.name_suggests. */
  name_suggests?: Allergen[];
  /** R59: outside the host's diet, allowed because group guests added every portion (checked against their own diet). */
  guest_diet?: true;
}

/** Returned by add_to_cart (success) and view_cart, and inside CART_CONFLICT. */
export interface CartView {
  version: number;
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItemView[];       // ascending dish_id
  subtotal: number;
  total: number;
  /** null when empty or when the user has no address. */
  eta_minutes: number | null;
  delivery_address: { label: string; source: AddressSource } | null;
  budget: number;
  over_budget: boolean;        // total > budget
  above_2000: boolean;         // total > 2000
  /** true if any item is blocked or any saved allergen restriction applies. */
  checkout_blocked: boolean;
  checkout_block_reasons: BlockReasonCode[]; // de-duplicated, E1–E5 order
  active_restrictions: ActiveRestrictions;
}

export type AddToCartOutput = CartView;
export type ViewCartOutput = CartView;

/** S1 tool names (subset of the brief's eight; names exact per brief p.2/p.5). */
export const S1_TOOL_NAMES = ["search_restaurants", "get_menu", "add_to_cart", "view_cart"] as const;

/** All eight brief tool names, for RR-3 (exact list). */
export const BRIEF_TOOL_NAMES = [
  "search_restaurants", "get_menu", "add_to_cart", "view_cart",
  "preview_order", "place_order", "track_order", "cancel_order",
] as const;
export type ToolName = (typeof BRIEF_TOOL_NAMES)[number];

/** Contract revision label; bump on any change after review (invalidates the review). */
export const CONTRACT_REVISION = "s1-draft-1" as const;
