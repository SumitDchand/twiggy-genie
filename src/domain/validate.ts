/**
 * Transport-independent input validation for the S1 tools. Strict: unknown keys are rejected.
 * The MCP adapter's schemas must be at least as strict; the domain re-validates regardless.
 */
import { CUISINES, LIMITS } from "./types.ts";
import type { AddToCartInput, DomainError, GetMenuInput, SearchRestaurantsInput } from "./types.ts";

type V<T> = { ok: true; value: T } | { ok: false; error: DomainError };

const fail = (field: string, message: string, reason = "SCHEMA", extra: Partial<NonNullable<DomainError["details"]>> = {}): { ok: false; error: DomainError } =>
  ({ ok: false, error: { code: "VALIDATION", message, details: { field, reason, ...extra } } });

/** Omitted arguments (undefined) mean {}. An explicit null is not an object and is rejected (MCP arguments is an object; CX-05). */
function asObject(input: unknown): Record<string, unknown> | null {
  if (input === undefined) return {};
  if (input === null) return null;
  return typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
}

/** Max id length and the id alphabet (CX-10): trimmed ids must be plain ASCII id text, so NUL and other storage-invalid text never reach a query. */
export const MAX_ID_LENGTH = 100;
export const ID_TEXT = /^[A-Za-z0-9_-]+$/;
export const isIdText = (raw: string): boolean => raw.length <= MAX_ID_LENGTH && ID_TEXT.test(raw.trim());

/** A caller-supplied key is echoed back only if it is short, plain identifier text; anything else is reported as "input" (CX-10). */
export const safeFieldName = (k: string): string => (/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(k) ? k : "input");

function unknownKey(obj: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  const k = Object.keys(obj).find((key) => !allowed.includes(key));
  return k === undefined ? undefined : safeFieldName(k);
}

const isInt = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

const SEARCH_KEYS = ["query", "cuisine", "city", "veg_only", "max_price", "min_rating", "max_eta_minutes", "min_spice", "include_closed"] as const;

export function validateSearch(input: unknown): V<SearchRestaurantsInput> {
  const o = asObject(input);
  if (!o) return fail("input", "Input must be an object");
  const extra = unknownKey(o, SEARCH_KEYS);
  if (extra !== undefined) return fail(extra, extra === "input" ? "Unknown field" : `Unknown field: ${extra}`);
  const out: SearchRestaurantsInput = {};
  if (o.query !== undefined) {
    if (typeof o.query !== "string") return fail("query", "query must be a string");
    const q = o.query.trim();
    // Code points, like JSON Schema maxLength (CX-06 #3), not UTF-16 units.
    if ([...q].length > LIMITS.MAX_QUERY_LENGTH) return fail("query", `query exceeds ${LIMITS.MAX_QUERY_LENGTH} characters`, "QUERY_TOO_LONG");
    if (q) out.query = q;
  }
  if (o.cuisine !== undefined) {
    if (typeof o.cuisine !== "string") return fail("cuisine", "cuisine must be a string");
    const c = CUISINES.find((x) => x.toLowerCase() === (o.cuisine as string).trim().toLowerCase());
    if (!c) return fail("cuisine", "Unknown cuisine", "UNKNOWN_CUISINE", { allowed: CUISINES });
    out.cuisine = c;
  }
  if (o.city !== undefined) {
    if (typeof o.city !== "string" || o.city.trim() === "") return fail("city", "city must be a non-blank string");
    out.city = o.city;
  }
  for (const k of ["veg_only", "include_closed"] as const) {
    if (o[k] !== undefined) {
      if (typeof o[k] !== "boolean") return fail(k, `${k} must be a boolean`);
      out[k] = o[k] as boolean;
    }
  }
  if (o.max_price !== undefined) { if (!isInt(o.max_price, 0)) return fail("max_price", "max_price must be an integer ≥ 0"); out.max_price = o.max_price; }
  if (o.max_eta_minutes !== undefined) { if (!isInt(o.max_eta_minutes, 0)) return fail("max_eta_minutes", "max_eta_minutes must be an integer ≥ 0"); out.max_eta_minutes = o.max_eta_minutes; }
  if (o.min_spice !== undefined) { if (!isInt(o.min_spice, LIMITS.MIN_SPICE, LIMITS.MAX_SPICE)) return fail("min_spice", "min_spice must be an integer 0..5"); out.min_spice = o.min_spice; }
  if (o.min_rating !== undefined) {
    if (typeof o.min_rating !== "number" || !Number.isFinite(o.min_rating) || o.min_rating < 0 || o.min_rating > 5) return fail("min_rating", "min_rating must be a number 0..5");
    out.min_rating = o.min_rating;
  }
  return { ok: true, value: out };
}

export function validateGetMenu(input: unknown): V<GetMenuInput> {
  const o = asObject(input);
  if (!o) return fail("input", "Input must be an object");
  const extra = unknownKey(o, ["restaurant_id"]);
  if (extra !== undefined) return fail(extra, extra === "input" ? "Unknown field" : `Unknown field: ${extra}`);
  if (typeof o.restaurant_id !== "string" || o.restaurant_id.trim() === "") return fail("restaurant_id", "restaurant_id is required");
  if (!isIdText(o.restaurant_id)) return fail("restaurant_id", `restaurant_id must be letters, digits, _ or - (≤ ${MAX_ID_LENGTH})`);
  return { ok: true, value: { restaurant_id: o.restaurant_id.trim().toUpperCase() } };
}

export function validateAddToCart(input: unknown): V<AddToCartInput & { quantity: number; mode: "add" | "set" }> {
  const o = asObject(input);
  if (!o) return fail("input", "Input must be an object");
  const extra = unknownKey(o, ["dish_id", "quantity", "mode", "expected_version", "replace_dish_id"]);
  if (extra !== undefined) return fail(extra, extra === "input" ? "Unknown field" : `Unknown field: ${extra}`);
  if (typeof o.dish_id !== "string" || o.dish_id.trim() === "") return fail("dish_id", "dish_id is required");
  if (!isIdText(o.dish_id)) return fail("dish_id", `dish_id must be letters, digits, _ or - (≤ ${MAX_ID_LENGTH})`);
  const mode = o.mode === undefined ? "add" : o.mode;
  if (mode !== "add" && mode !== "set") return fail("mode", 'mode must be "add" or "set"');
  const quantity = o.quantity === undefined ? 1 : o.quantity;
  if (typeof quantity !== "number" || !Number.isInteger(quantity)) return fail("quantity", "quantity must be an integer");
  const min = mode === "add" ? LIMITS.MIN_ADD_QUANTITY : 0;
  if (quantity < min || quantity > LIMITS.MAX_LINE_QUANTITY) return fail("quantity", `quantity must be ${min}..${LIMITS.MAX_LINE_QUANTITY} for mode ${mode}`);
  const line = { dish_id: o.dish_id.trim().toUpperCase(), quantity };
  // R34: an atomic swap replaces one reviewed line with another dish in a single versioned write.
  let replace_dish_id: string | undefined;
  if (o.replace_dish_id !== undefined) {
    if (typeof o.replace_dish_id !== "string" || !isIdText(o.replace_dish_id)) return fail("replace_dish_id", "replace_dish_id must be a dish id");
    replace_dish_id = o.replace_dish_id.trim().toUpperCase();
    if (mode !== "add" || quantity < LIMITS.MIN_ADD_QUANTITY) return fail("replace_dish_id", 'replace_dish_id needs mode "add" and quantity ≥ 1');
    if (replace_dish_id === line.dish_id) return fail("replace_dish_id", "replace_dish_id must differ from dish_id");
    if (!Object.hasOwn(o, "expected_version")) return fail("expected_version", "expected_version is required with replace_dish_id");
  }
  if (mode === "add" && !("expected_version" in o)) return { ok: true, value: { ...line, mode } };
  const expected_version = o.expected_version;
  if (!Object.hasOwn(o, "expected_version") || !isInt(expected_version, 0))
    return fail("expected_version", "Use the nonnegative integer version of the reviewed cart. Required for set and removal.");
  return { ok: true, value: { ...line, mode, expected_version, ...(replace_dish_id ? { replace_dish_id } : {}) } };
}

export function validateViewCart(input: unknown): V<Record<string, never>> {
  const o = asObject(input);
  if (!o) return fail("input", "Input must be an object");
  const extra = unknownKey(o, []);
  if (extra !== undefined) return fail(extra, extra === "input" ? "Unknown field" : `Unknown field: ${extra}`);
  return { ok: true, value: {} };
}
