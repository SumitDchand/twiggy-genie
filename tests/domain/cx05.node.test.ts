/**
 * Regressions for Codex's CX-05 R4.4 findings on Claude's domain code. OUR tests.
 * R-01 reproduces Codex's exact scenario; it failed before the fix (recorded in CLAUDE_HANDOFF R5).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import { createCommerceService } from "../../src/domain/commerce.ts";
import { isRestrictionLikeKey, normalizeProfileInput } from "../../src/domain/profile.ts";
import { makeMemoryRepo } from "./memoryRepo.ts";

const root = new URL("../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const RESTAURANTS: Restaurant[] = json("twiggy_genie_v1/restaurants.json");
const DISHES: Dish[] = json("twiggy_genie_v1/dishes.json");
const FIX: Record<string, UserContext> = json("src/domain/examples/slice1.json").fixture_users;

test("R-01 CART_CONFLICT snapshot uses the CURRENT profile, not the caller's stale context (Codex repro)", async () => {
  // u_example is veg + peanut. Start from a stale context without peanut so D0010 (lists peanut) can be added.
  const stale: UserContext = { ...FIX.u_example!, allergens: [], profileVersion: 1 };
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: [stale] });
  const svc = createCommerceService(repo);
  assert.ok((await svc.addToCart(stale, { dish_id: "D0010" })).ok);
  repo.setProfile({ ...stale, allergens: ["peanut"], profileVersion: 2 }); // committed profile change
  repo.faults.casFailures = 1;
  const r = await svc.addToCart(stale, { dish_id: "D0010", quantity: 0, mode: "set", expected_version: 1 });
  assert.ok(!r.ok);
  assert.equal(r.error.code, "CART_CONFLICT");
  const cc = r.error.current_cart!;
  assert.deepEqual(cc.active_restrictions.allergens, ["peanut"]);
  const d10 = cc.items.find((i) => i.dish_id === "D0010")!;
  assert.equal(d10.allowed, false);
  assert.deepEqual(d10.blocked_reasons.map((b) => b.code), ["ALLERGEN_CONFLICT"]);
  assert.equal(cc.checkout_blocked, true);
  assert.deepEqual(cc.checkout_block_reasons, ["ALLERGEN_CONFLICT"]);
});

test("R-02 a missing owner profile fails closed before any mutation (no fallback to the caller context)", async () => {
  const ghost: UserContext = { ...FIX.u_example!, userId: "ghost" };
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: [FIX.u_example!] });
  const svc = createCommerceService(repo);
  for (const input of [{ dish_id: "D0013" }, { dish_id: "D0013", quantity: 0, mode: "set", expected_version: 0 }, { dish_id: "D0013", quantity: 2, mode: "set", expected_version: 0 }]) {
    const r = await svc.addToCart(ghost, input);
    assert.ok(!r.ok, JSON.stringify(input));
    assert.equal(r.error.code, "NOT_FOUND");
    assert.equal(r.error.details?.field, "profile");
  }
  assert.deepEqual(await repo.getCart("ghost"), { userId: "ghost", version: 0, lines: [] });
});

test("R-03 restriction-like keys are rejected in any spelling; strict mode allowlists fields", () => {
  const base = { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 };
  for (const k of ["foodAllergies", "extra_restrictions", "Allergens", "ALLERGIES", "nut-free", "Dietary-Needs", "avoid_list", "is_vegan", "halal", "lactoseIntolerant"]) {
    const r = normalizeProfileInput({ ...base, [k]: ["x"] });
    assert.ok(!r.ok, k);
    assert.equal(r.error.reason, "UNSUPPORTED_RESTRICTION_FIELD", k);
  }
  // Codex's token envelope (src/auth/eval.ts) lists inert keys; none may be misread as a restriction.
  for (const k of ["diet", "allergens", "city", "budget", "userId", "user_id", "address", "metadata", "name", "id"]) assert.equal(isRestrictionLikeKey(k), false, k);
  assert.ok(normalizeProfileInput({ ...base, metadata: { a: 1 } }).ok, "non-strict ignores inert keys");
  const strict = normalizeProfileInput({ ...base, metadata: {} }, { strict: true });
  assert.ok(!strict.ok && strict.error.reason === "UNKNOWN_FIELD" && strict.error.field === "metadata");
  assert.ok(normalizeProfileInput({ ...base, metadata: {} }, { strict: true, extraKeys: ["metadata"] }).ok);
  assert.ok(normalizeProfileInput(base, { strict: true }).ok);
  // Inherited properties are never read.
  assert.ok(!normalizeProfileInput(Object.create({ ...base })).ok);
});
