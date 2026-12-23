/**
 * Profile normalisation shared by the token route (Codex, app/api/eval/token) and the domain.
 * Rules: CX-02/CX-03 (D1, D2 rejected). Pure; no I/O. Lookups are own-property only.
 */
import { ALLERGENS, ALLERGEN_SPELLINGS, CITIES, CITY_ALIASES, DIET_ALIASES } from "./types.ts";
import type { Allergen, City, Diet } from "./types.ts";

export interface NormalizedProfile {
  diet: Diet;
  allergens: Allergen[];
  unrecognizedAllergens: string[];
  city: string;
  served: boolean;
  budget: number;
  /** R32: present (true) only for an explicit acknowledgement with a recognised, non-empty allergen list. */
  allergenTagsAcknowledged?: true;
}

export type ProfileError = { field: string; reason: string };
export type ProfileResult = { ok: true; value: NormalizedProfile } | { ok: false; error: ProfileError };

/** Keys that look like a restriction. Rejected rather than silently dropped (CX-02). */
export const RESTRICTION_LIKE_KEYS: readonly string[] = [
  "allergies", "allergy", "allergen", "intolerances", "intolerance", "restrictions",
  "dietary_restrictions", "diet_type", "dietary", "exclude", "excluded_allergens", "avoid",
];

/** The four token/profile fields (brief p.2). */
export const PROFILE_FIELDS: readonly string[] = ["diet", "allergens", "city", "budget"];

/**
 * Any other key whose letters (case-insensitive, separators removed) contain one of these stems is
 * treated as a restriction we cannot honour, and is rejected rather than dropped (CX-05: catches
 * foodAllergies, extra_restrictions, Allergens and similar).
 */
const RESTRICTION_STEMS = /allerg|intoleran|restrict|avoid|exclu|diet|veg|jain|halal|kosher|vegan|nut|gluten|dairy|lactose|sensitiv/;

/** R32: optional explicit acknowledgement that menu allergen tags are incomplete. Boolean only. */
export const ACK_FIELD = "allergen_tags_acknowledged";

export function isRestrictionLikeKey(key: string): boolean {
  if (PROFILE_FIELDS.includes(key) || key === ACK_FIELD) return false;
  const norm = key.toLowerCase().replace(/[^a-z]/g, "");
  return RESTRICTION_LIKE_KEYS.includes(key) || RESTRICTION_STEMS.test(norm);
}

export interface NormalizeOptions {
  /**
   * Strict allowlist: reject every key outside PROFILE_FIELDS and `extraKeys` (reason UNKNOWN_FIELD).
   * Use it for every caller except one that already enforces its own envelope (CX-05).
   */
  strict?: boolean;
  extraKeys?: readonly string[];
}

const own = <V>(table: Readonly<Record<string, V>>, key: string): V | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

export function normalizeDiet(value: unknown): Diet | null {
  if (typeof value !== "string") return null;
  return own(DIET_ALIASES, value.trim().toLowerCase()) ?? null;
}

export function normalizeCity(value: unknown): { city: string; served: boolean } | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const trimmed = value.trim();
  const canonical: City | undefined = own(CITY_ALIASES, trimmed.toLowerCase());
  return canonical ? { city: canonical, served: true } : { city: trimmed, served: false };
}

/** null when not an array or any element is not a non-blank string. */
export function normalizeAllergens(value: unknown): { allergens: Allergen[]; unrecognized: string[] } | null {
  if (!Array.isArray(value)) return null;
  const known = new Set<Allergen>();
  const unknown = new Map<string, string>(); // folded → first trimmed spelling
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") return null;
    const trimmed = item.trim();
    const folded = trimmed.toLowerCase();
    const hit = own(ALLERGEN_SPELLINGS, folded);
    if (hit) known.add(hit);
    else if (!unknown.has(folded)) unknown.set(folded, trimmed);
  }
  return { allergens: ALLERGENS.filter((a) => known.has(a)), unrecognized: [...unknown.values()] };
}

/** Integer rupees ≥ 0, or a trimmed digit string within safe-integer range. Missing/fractional → null. */
export function normalizeBudget(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/** Validates a POST /api/eval/token body. On error nothing should be persisted (caller's duty). */
export function normalizeProfileInput(body: unknown, opts: NormalizeOptions = {}): ProfileResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: { field: "body", reason: "NOT_OBJECT" } };
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (isRestrictionLikeKey(key)) return { ok: false, error: { field: key, reason: "UNSUPPORTED_RESTRICTION_FIELD" } };
  }
  if (opts.strict) {
    const allowed = [...PROFILE_FIELDS, ACK_FIELD, ...(opts.extraKeys ?? [])];
    const extra = Object.keys(b).find((k) => !allowed.includes(k));
    if (extra !== undefined) return { ok: false, error: { field: extra, reason: "UNKNOWN_FIELD" } };
  }
  const diet = normalizeDiet(own(b, "diet"));
  if (!diet) return { ok: false, error: { field: "diet", reason: "INVALID" } };
  const allergens = normalizeAllergens(own(b, "allergens"));
  if (!allergens) return { ok: false, error: { field: "allergens", reason: "INVALID" } };
  const city = normalizeCity(own(b, "city"));
  if (!city) return { ok: false, error: { field: "city", reason: "INVALID" } };
  const budget = normalizeBudget(own(b, "budget"));
  if (budget === null) return { ok: false, error: { field: "budget", reason: "INVALID" } };
  const ack = own(b, ACK_FIELD);
  if (ack !== undefined && typeof ack !== "boolean") return { ok: false, error: { field: ACK_FIELD, reason: "INVALID" } };
  // Only a recognised, non-empty list can be checked against tags. Unrecognised labels keep ordering paused.
  const acknowledged = ack === true && allergens.allergens.length > 0 && allergens.unrecognized.length === 0;
  return {
    ok: true,
    value: { diet, allergens: allergens.allergens, unrecognizedAllergens: allergens.unrecognized, city: city.city, served: city.served, budget,
      ...(acknowledged ? { allergenTagsAcknowledged: true as const } : {}) },
  };
}

export const SERVED_CITIES: readonly string[] = CITIES;
