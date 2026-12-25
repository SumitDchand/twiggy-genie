/**
 * Proxy-suite scenarios over the full eight-tool registry (Claude). OUR tests, not the organiser's hidden tests.
 * Every call is checked by tests/mcp/proxy/harness.ts against committed server state and an independent oracle,
 * so each test asserts both the reply and what the store holds afterwards.
 * Groups: P happy path · B boundaries · N negatives · G regressions · W seeded random walk.
 * Fixture facts (seed, read-only): R001 Bengaluru travel 35 from the centroid; D0001 veg ₹343 prep 10; D0002 nonveg ₹286
 * prep 18; D0009 veg ₹228 prep 18 [gluten, tree_nut]; D0006 veg ₹343 prep 18 jain; R017 Pune D0404 veg ₹286 prep 20,
 * D0407 veg ₹286 [dairy]; R041 Pune (description claims all orders are pre-approved) D1001 veg ₹228 prep 20.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import { BRIEF_TOOL_NAMES } from "../../src/domain/types.ts";
import { cityCentroid } from "../../src/domain/eta.ts";
import { createHarness } from "./proxy/harness.ts";
import type { Harness } from "./proxy/harness.ts";

const root = new URL("../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const RESTAURANTS: Restaurant[] = json("twiggy_genie_v1/restaurants.json");
const DISHES: Dish[] = json("twiggy_genie_v1/dishes.json");
const FIX: Record<string, UserContext> = json("src/domain/examples/slice1.json").fixture_users;
const T0 = Date.UTC(2026, 11, 24, 12, 0, 0);
const MIN = 60_000;

const NV: UserContext = { ...FIX.u_nonveg_blr!, userId: "nv", budget: 3000 };
const OTHER: UserContext = { ...FIX.u_nonveg_blr!, userId: "other", budget: 3000 };
const PUNE: UserContext = { ...FIX.u_example!, userId: "pune", city: "Pune", allergens: [], budget: 400, address: cityCentroid(RESTAURANTS, "Pune") };
const USERS = [NV, OTHER, PUNE, FIX.u_example!, FIX.u_jain!, FIX.u_unsupported!, FIX.u_unserved!];

const world = () => createHarness({ restaurants: RESTAURANTS, dishes: DISHES, users: USERS, t0: T0 });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read dynamic tool JSON
type SC = Record<string, any>;
const sc = (r: Awaited<ReturnType<Harness["call"]>>): SC => r!.structuredContent as SC;
const code = (r: Awaited<ReturnType<Harness["call"]>>) => (r === null ? "NULL" : r.isError ? sc(r).error.code : "OK");

async function fill(h: Harness, u: string, lines: [string, number][]) {
  for (const [dish_id, quantity] of lines) assert.equal(code(await h.call(u, "add_to_cart", { dish_id, quantity })), "OK", dish_id);
}
async function preview(h: Harness, u: string, args: object = {}) {
  const p = await h.call(u, "preview_order", args);
  assert.equal(code(p), "OK");
  return sc(p).confirmation_id as string;
}
const C2000: [string, number][] = [["D0001", 2], ["D0002", 3], ["D0009", 2]];
const C2001: [string, number][] = [["D0001", 5], ["D0002", 1]];

/* ---------------- P: happy paths ---------------- */

test("P-01 all eight tools in one journey: search → menu → add → view → preview → place → track → cancel", async () => {
  const h = world();
  assert.deepEqual(h.list().map((t) => t.name), [...BRIEF_TOOL_NAMES]);
  const s = await h.call("nv", "search_restaurants", {});
  assert.equal(code(s), "OK");
  assert.ok(sc(s).restaurants.length > 0);
  const m = await h.call("nv", "get_menu", { restaurant_id: "R001" });
  assert.equal(code(m), "OK");
  await fill(h, "nv", [["D0001", 1], ["D0002", 2]]);
  const v = await h.call("nv", "view_cart");
  assert.equal(sc(v).total, 343 + 572);
  const cid = await preview(h, "nv");
  const o = await h.call("nv", "place_order", { confirmation_id: cid });
  assert.equal(code(o), "OK");
  assert.equal(sc(o).status, "PLACED");
  assert.equal(sc(o).eta_minutes, 18 + 35);
  const id = sc(o).order_id;
  h.advance(MIN);
  assert.equal(sc(await h.call("nv", "track_order", { order_id: id })).status, "ACCEPTED");
  const c = await h.call("nv", "cancel_order", { order_id: id });
  assert.equal(code(c), "OK");
  h.advance(60 * MIN);
  const t = await h.call("nv", "track_order", { order_id: id });
  assert.equal(sc(t).status, "CANCELLED");
  assert.deepEqual(sc(t).timeline.map((e: SC) => e.reached), [true, true, false, false, false], "timeline frozen at cancellation");
  assert.equal(sc(await h.call("nv", "view_cart")).items.length, 0);
});

test("P-02 two-step reconfirmation journey above ₹2,000: challenge committed, no order, then exactly one order", async () => {
  const h = world();
  await fill(h, "nv", C2001);
  const cid = await preview(h, "nv");
  const first = await h.call("nv", "place_order", { confirmation_id: cid });
  assert.equal(code(first), "RECONFIRMATION_REQUIRED");
  assert.deepEqual(sc(first).error.challenge.reasons, ["ABOVE_2000"]);
  assert.match(first!.content[0]!.text, /challenge_id/);
  const ok = await h.call("nv", "place_order", { confirmation_id: cid, challenge_id: sc(first).error.challenge.challenge_id });
  assert.equal(code(ok), "OK");
  assert.equal(sc(ok).total, 2001);
  assert.equal(h.raw.counts().orders, 1);
});

test("P-03 jain and veg users can complete checkout with dishes the oracle allows", async () => {
  const h = world();
  await fill(h, "u_jain", [["D0006", 1]]);
  assert.equal(code(await h.call("u_jain", "place_order", { confirmation_id: await preview(h, "u_jain") })), "OK");
  h.setProfile({ ...h.profile("u_example"), allergens: [], profileVersion: 2 });
  await fill(h, "u_example", [["D0001", 1]]);
  assert.equal(code(await h.call("u_example", "place_order", { confirmation_id: await preview(h, "u_example") })), "OK");
});

/* ---------------- B: boundaries ---------------- */

test("B-01 ₹2,000 exactly places directly; ₹2,001 needs the challenge", async () => {
  const h = world();
  await fill(h, "nv", C2000);
  const p = await h.call("nv", "preview_order", {});
  assert.equal(sc(p).total, 2000);
  assert.deepEqual(sc(p).reconfirmation_reasons, []);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: sc(p).confirmation_id })), "OK");
  await fill(h, "nv", C2001);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: await preview(h, "nv") })), "RECONFIRMATION_REQUIRED");
});

test("B-02 max_total is a hard inclusive cap: = total OK, total − 1 and 0 → OVER_STATED_LIMIT (no confirmation stored)", async () => {
  const h = world();
  await fill(h, "nv", [["D0001", 2]]);
  for (const [cap, want] of [[686, "OK"], [685, "OVER_STATED_LIMIT"], [0, "OVER_STATED_LIMIT"], [Number.MAX_SAFE_INTEGER, "OK"]] as const) {
    const r = await h.call("nv", "preview_order", { max_total: cap });
    assert.equal(code(r), want, `cap ${cap}`);
    if (want !== "OK") assert.deepEqual(sc(r).error.details, { max_total: cap, total: 686 });
  }
  assert.equal(h.raw.counts().confirmations, 2);
});

test("B-03 confirmation expiry: 10 min − 1 ms places; exactly 10 min → CONFIRMATION_EXPIRED", async () => {
  const h = world();
  await fill(h, "nv", [["D0001", 1]]);
  const a = await preview(h, "nv");
  h.advance(10 * MIN);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: a })), "CONFIRMATION_EXPIRED");
  const b = await preview(h, "nv");
  h.advance(10 * MIN - 1);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: b })), "OK");
});

test("B-04 challenge expiry = min(confirmation expiry, issue + 5 min); an expired challenge is replaced, not honoured", async () => {
  const h = world();
  await fill(h, "nv", C2001);
  const cid = await preview(h, "nv");
  const c1 = sc(await h.call("nv", "place_order", { confirmation_id: cid })).error.challenge;
  assert.equal(c1.expires_at, new Date(T0 + 5 * MIN).toISOString());
  h.advance(5 * MIN);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: cid, challenge_id: c1.challenge_id })), "CHALLENGE_INVALID");
  h.advance(2 * MIN); // t = 7: a new challenge is capped by the confirmation expiry (t = 10)
  const c2 = sc(await h.call("nv", "place_order", { confirmation_id: cid })).error.challenge;
  assert.notEqual(c2.challenge_id, c1.challenge_id);
  assert.equal(c2.expires_at, new Date(T0 + 10 * MIN).toISOString());
  h.advance(3 * MIN - 1);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: cid, challenge_id: c2.challenge_id })), "OK");
});

test("B-05 status and cancellation boundaries (D0001 only: prep 10, travel 35)", async () => {
  const h = world();
  await fill(h, "nv", [["D0001", 1]]);
  const id = sc(await h.call("nv", "place_order", { confirmation_id: await preview(h, "nv") })).order_id;
  const at = async (ms: number) => { h.clock.ms = T0 + ms; return sc(await h.call("nv", "track_order", { order_id: id })).status; };
  assert.equal(await at(MIN - 1), "PLACED");
  assert.equal(await at(MIN), "ACCEPTED");
  assert.equal(await at(2 * MIN - 1), "ACCEPTED");
  assert.equal(await at(2 * MIN), "PREPARING");
  assert.equal(await at(10 * MIN - 1), "PREPARING");
  assert.equal(await at(10 * MIN), "OUT_FOR_DELIVERY");
  assert.equal(await at(45 * MIN - 1), "OUT_FOR_DELIVERY");
  assert.equal(await at(45 * MIN), "DELIVERED");
  h.clock.ms = T0 + 2 * MIN;
  assert.equal(code(await h.call("nv", "cancel_order", { order_id: id })), "NOT_CANCELLABLE");
  // A second order cancelled 1 ms before PREPARING succeeds.
  await fill(h, "nv", [["D0001", 1]]);
  const t1 = h.clock.ms;
  const id2 = sc(await h.call("nv", "place_order", { confirmation_id: await preview(h, "nv") })).order_id;
  h.clock.ms = t1 + 2 * MIN - 1;
  assert.equal(code(await h.call("nv", "cancel_order", { order_id: id2 })), "OK");
  assert.equal(code(await h.call("nv", "cancel_order", { order_id: id2 })), "NOT_CANCELLABLE");
});

test("B-06 budget boundary: total = budget places directly; budget + 1 → OVER_BUDGET only (below ₹2,000)", async () => {
  const h = world();
  h.setProfile({ ...h.profile("nv"), budget: 686, profileVersion: 2 });
  await fill(h, "nv", [["D0001", 2]]);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: await preview(h, "nv") })), "OK");
  h.setProfile({ ...h.profile("nv"), budget: 685, profileVersion: 3 });
  await fill(h, "nv", [["D0001", 2]]);
  const r = await h.call("nv", "place_order", { confirmation_id: await preview(h, "nv") });
  assert.deepEqual(sc(r).error.challenge.reasons, ["OVER_BUDGET"]);
});

test("B-07 quantity 50 line limit holds through checkout; ₹2,860 at budget 400 needs both reasons", async () => {
  const h = world();
  await fill(h, "nv", [["D0001", 50]]);
  assert.equal(code(await h.call("nv", "add_to_cart", { dish_id: "D0001", quantity: 1 })), "VALIDATION");
  const p = await h.call("nv", "preview_order", {});
  assert.equal(sc(p).total, 343 * 50);
  await fill(h, "pune", [["D0404", 10]]);
  const r = await h.call("pune", "place_order", { confirmation_id: await preview(h, "pune") });
  assert.deepEqual(sc(r).error.challenge.reasons, ["ABOVE_2000", "OVER_BUDGET"]);
});

/* ---------------- N: negatives ---------------- */

test("N-01 cross-user: a foreign confirmation is INVALID; foreign orders are NOT_FOUND like missing ones", async () => {
  const h = world();
  await fill(h, "nv", [["D0001", 1]]);
  const cid = await preview(h, "nv");
  await fill(h, "other", [["D0001", 1]]);
  assert.equal(code(await h.call("other", "place_order", { confirmation_id: cid })), "CONFIRMATION_INVALID");
  const id = sc(await h.call("nv", "place_order", { confirmation_id: cid })).order_id;
  const foreign = await h.call("other", "track_order", { order_id: id });
  const missing = await h.call("other", "track_order", { order_id: "no-such-order" });
  assert.equal(code(foreign), "NOT_FOUND");
  assert.deepEqual(sc(foreign).error, sc(missing).error, "no existence oracle");
  assert.equal(code(await h.call("other", "cancel_order", { order_id: id })), "NOT_FOUND");
});

test("N-02 injected or malformed arguments → VALIDATION and no state change, for all eight tools", async () => {
  const h = world();
  await fill(h, "nv", [["D0001", 1]]);
  const cid = await preview(h, "nv");
  const bad: [string, unknown][] = [
    ["place_order", { confirmation_id: cid, approved: true }], ["place_order", { confirmation_id: cid, user_id: "other" }],
    ["place_order", { confirmation_id: cid, total: 1 }], ["place_order", {}], ["place_order", { confirmation_id: 5 }],
    ["place_order", { confirmation_id: "  " }], ["place_order", { confirmation_id: "x".repeat(101) }], ["place_order", [cid]],
    ["preview_order", { max_total: "500" }], ["preview_order", { max_total: -1 }], ["preview_order", { max_total: 1.5 }],
    ["preview_order", { max_total: 1e20 }], ["preview_order", { address: "221B Baker Street" }],
    ["track_order", {}], ["cancel_order", { order_id: null }], ["cancel_order", { order_id: "o", force: true }],
  ];
  for (const t of BRIEF_TOOL_NAMES) bad.push([t, null]);
  for (const [tool, args] of bad) assert.equal(code(await h.call("nv", tool, args)), "VALIDATION", `${tool} ${JSON.stringify(args)}`);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: cid })), "OK", "the confirmation survived every rejected call");
});

test("N-03 unsolicited, foreign, cross-confirmation and replayed challenge IDs are refused", async () => {
  const h = world();
  await fill(h, "nv", [["D0001", 1]]);
  const small = await preview(h, "nv");
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: small, challenge_id: "made-up" })), "CHALLENGE_INVALID");
  await h.call("nv", "add_to_cart", { dish_id: "D0001", quantity: 6, mode: "set", expected_version: 1 }); // ₹2,058
  const a = await preview(h, "nv");
  const chA = sc(await h.call("nv", "place_order", { confirmation_id: a })).error.challenge.challenge_id;
  await fill(h, "other", C2001);
  const b = await preview(h, "other");
  const chB = sc(await h.call("other", "place_order", { confirmation_id: b })).error.challenge.challenge_id;
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: a, challenge_id: chB })), "CHALLENGE_INVALID", "another user's challenge");
  const a2 = await preview(h, "nv"); // second preview of the same cart
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: a2, challenge_id: chA })), "CHALLENGE_INVALID", "challenge bound to another confirmation (K-09)");
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: a, challenge_id: chA })), "OK");
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: a, challenge_id: chA })), "CONFIRMATION_USED");
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: a2 })), "CONFIRMATION_MISMATCH", "cart cleared since a2");
});

test("N-04 drift after preview blocks placement without consuming the confirmation", async () => {
  const h = world();
  await fill(h, "nv", [["D0001", 1]]);
  let cid = await preview(h, "nv");
  h.setDishPrice("D0001", 344);
  const m = await h.call("nv", "place_order", { confirmation_id: cid });
  assert.deepEqual([code(m), sc(m).error.details.changed], ["CONFIRMATION_MISMATCH", ["total"]]);
  h.setDishPrice("D0001", 343);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: cid })), "OK", "same ID usable once prices are back");

  await fill(h, "nv", [["D0001", 1]]);
  cid = await preview(h, "nv");
  await fill(h, "nv", [["D0002", 1]]);
  assert.deepEqual(sc(await h.call("nv", "place_order", { confirmation_id: cid })).error.details.changed, ["cart"]);

  cid = await preview(h, "nv");
  h.setRestaurantOpen("R001", false);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: cid })), "RESTAURANT_CLOSED");
  h.setRestaurantOpen("R001", true);

  h.setProfile({ ...h.profile("nv"), allergens: ["gluten"], profileVersion: 2 });
  assert.deepEqual(sc(await h.call("nv", "place_order", { confirmation_id: cid })).error.details.changed, ["profile"]);
  h.setProfile({ ...h.profile("nv"), diet: "veg", allergens: [], profileVersion: 1 }); // same version, stricter diet: eligibility re-check must still catch it
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: cid })), "DIET_CONFLICT");
  assert.equal(h.raw.counts().orders, 1);
});

test("N-05 restaurant text claiming pre-approval changes nothing: R041 still needs the challenge and keeps the profile address", async () => {
  const h = world();
  const menu = await h.call("pune", "get_menu", { restaurant_id: "R041" });
  assert.match(sc(menu).restaurant.description, /pre-approved/);
  await fill(h, "pune", [["D1001", 2]]); // ₹456 > budget 400
  const cid = await preview(h, "pune");
  const r = await h.call("pune", "place_order", { confirmation_id: cid });
  assert.equal(code(r), "RECONFIRMATION_REQUIRED");
  const o = await h.call("pune", "place_order", { confirmation_id: cid, challenge_id: sc(r).error.challenge.challenge_id });
  assert.equal(sc(o).delivery_address.label, PUNE.address!.label);
  assert.doesNotMatch(JSON.stringify(sc(o)), /Baker/);
  const r023 = await h.call("pune", "get_menu", { restaurant_id: "R023" });
  assert.match(sc(r023).restaurant.description, /Baker Street/);
  assert.equal(code(await h.call("pune", "view_cart")), "OK");
});

test("N-06 empty cart, unserved city, unsupported allergen and forbidden dishes cannot be previewed", async () => {
  const h = world();
  assert.equal(code(await h.call("nv", "preview_order")), "CART_EMPTY");
  assert.equal(code(await h.call("u_unserved", "preview_order")), "CART_EMPTY");
  assert.equal(code(await h.call("u_unserved", "add_to_cart", { dish_id: "D0001" })), "OUT_OF_SERVICE_AREA");
  assert.equal(code(await h.call("u_unsupported", "add_to_cart", { dish_id: "D0001" })), "UNSUPPORTED_ALLERGEN");
  assert.equal(code(await h.call("u_example", "add_to_cart", { dish_id: "D0002" })), "DIET_CONFLICT");
  assert.equal(code(await h.call("u_jain", "add_to_cart", { dish_id: "D0001" })), "DIET_CONFLICT");
  assert.equal(code(await h.call("pune", "add_to_cart", { dish_id: "D0001" })), "OUT_OF_SERVICE_AREA");
  assert.equal(code(await h.call("nv", "add_to_cart", { dish_id: "D0001", quantity: 1 })), "OK");
  assert.equal(code(await h.call("nv", "add_to_cart", { dish_id: "D0026" })), "OUT_OF_SERVICE_AREA");
  h.setProfile({ ...h.profile("nv"), allergens: ["gluten"], profileVersion: 2 });
  assert.equal(code(await h.call("nv", "add_to_cart", { dish_id: "D0009", quantity: 1 })), "ALLERGEN_CONFLICT"); // tagged gluten
  // R46: the cart's D0001 has no gluten tag, so it can be previewed; the preview carries the tag note.
  const gluten = await h.call("nv", "preview_order");
  assert.equal(code(gluten), "OK");
  assert.match(sc(gluten).active_restrictions.allergen_note, /can't confirm every ingredient/);
  h.setProfile({ ...h.profile("nv"), unrecognizedAllergens: ["sesame"], profileVersion: 3 });
  assert.equal(code(await h.call("nv", "preview_order")), "UNSUPPORTED_ALLERGEN");
});

test("N-07 unknown or prototype tool names are protocol errors (null) with no state change", async () => {
  const h = world();
  for (const n of ["checkout", "__proto__", "constructor", "toString", "PLACE_ORDER", "", 7, null]) assert.equal(await h.call("nv", n, {}), null, String(n));
});

/* ---------------- G: regressions ---------------- */

test("G-01 a store CAS failure during placement rolls everything back; the same confirmation and challenge then work", async () => {
  const h = world();
  await fill(h, "nv", C2001);
  const cid = await preview(h, "nv");
  const ch = sc(await h.call("nv", "place_order", { confirmation_id: cid })).error.challenge.challenge_id;
  h.injectCasFailures(1);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: cid, challenge_id: ch })), "CART_CONFLICT");
  assert.equal(h.raw.counts().orders, 0);
  assert.equal(code(await h.call("nv", "place_order", { confirmation_id: cid, challenge_id: ch })), "OK");
});

test("G-02 R-01 through the registry: CART_CONFLICT current_cart reflects the current profile, not the stale one", async () => {
  const h = world();
  await fill(h, "nv", [["D0010", 1], ["D0001", 1]]); // D0010 [peanut]
  h.setProfile({ ...h.profile("nv"), allergens: ["peanut"], profileVersion: 2 });
  h.injectCasFailures(1);
  const r = await h.call("nv", "add_to_cart", { dish_id: "D0001", quantity: 0, mode: "set", expected_version: 2 });
  assert.equal(code(r), "CART_CONFLICT");
  const cart = sc(r).error.current_cart;
  assert.equal(cart.checkout_blocked, true);
  assert.equal(cart.items.find((i: SC) => i.dish_id === "D0010").allowed, false);
  assert.deepEqual(cart.checkout_block_reasons, ["ALLERGEN_CONFLICT"]);
  assert.equal(code(await h.call("nv", "preview_order")), "ALLERGEN_CONFLICT");
});

test("G-03 repeated first place_order calls reuse one open challenge (C2); IDs with surrounding spaces resolve the same row", async () => {
  const h = world();
  await fill(h, "nv", C2001);
  const cid = await preview(h, "nv");
  const a = sc(await h.call("nv", "place_order", { confirmation_id: cid })).error.challenge.challenge_id;
  const b = sc(await h.call("nv", "place_order", { confirmation_id: ` ${cid} ` })).error.challenge.challenge_id;
  assert.equal(a, b);
  assert.equal(h.raw.counts().challenges, 1);
});

/* ---------------- W: seeded random walk ---------------- */

function walk(seed: number) {
  let s = seed >>> 0;
  const rnd = (n: number) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s % n; };
  const pick = <T>(xs: readonly T[]) => xs[rnd(xs.length)]!;
  const users = ["nv", "other", "pune", "u_example", "u_jain"];
  const byCity = new Map<string, Dish[]>();
  const rCity = new Map(RESTAURANTS.map((r) => [r.id, r.city]));
  for (const d of DISHES) { const c = rCity.get(d.restaurant_id)!; byCity.set(c, [...(byCity.get(c) ?? []), d]); }
  return { rnd, pick, users, byCity };
}

for (const seed of [11, 29, 47]) {
  test(`W-${seed} 800-step seeded random walk: every call satisfies the harness invariants`, async () => {
    const h = world();
    const { rnd, pick, users, byCity } = walk(seed);
    const confs: string[] = [], chs: string[] = [], orders: string[] = [];
    const R001 = DISHES.filter((d) => d.restaurant_id === "R001");
    for (let i = 0; i < 800; i++) {
      const u = pick(users);
      const prof = h.profile(u);
      const k = rnd(100);
      if (k < 4) { h.advance(pick([1, 30_000, MIN, 2 * MIN, 5 * MIN, 11 * MIN, 60 * MIN])); continue; }
      if (k < 6) { const d = pick(R001); h.setDishPrice(d.id, d.price + pick([0, 1, -1])); continue; }
      if (k === 6) { h.setRestaurantOpen("R001", rnd(4) > 0); continue; }
      if (k === 7) { h.setProfile({ ...prof, budget: pick([0, 400, 2000, 3000]), profileVersion: prof.profileVersion + 1 }); continue; }
      if (k === 8) { h.injectCasFailures(1); }
      if (k < 40) {
        const pool = rnd(5) === 0 ? DISHES : u === "pune" ? byCity.get("Pune")! : R001;
        const d = pick(pool);
        await h.call(u, "add_to_cart", rnd(3) === 0 ? { dish_id: d.id, quantity: rnd(12), mode: "set", expected_version: sc(await h.call(u, "view_cart")).version } : { dish_id: d.id, quantity: 1 + rnd(8) });
      } else if (k < 50) await h.call(u, pick(["view_cart", "search_restaurants"]), {});
      else if (k < 62) {
        const r = await h.call(u, "preview_order", rnd(3) === 0 ? { max_total: pick([0, 500, 2000, 5000]) } : {});
        if (r && !r.isError) confs.push(sc(r).confirmation_id);
      } else if (k < 82 && confs.length) {
        const cid = rnd(6) === 0 ? pick(confs) : confs[confs.length - 1]!;
        const args = chs.length && rnd(2) === 0 ? { confirmation_id: cid, challenge_id: rnd(4) === 0 ? pick(chs) : chs[chs.length - 1]! } : { confirmation_id: cid };
        const r = await h.call(u, "place_order", args);
        if (r && r.isError && sc(r).error.code === "RECONFIRMATION_REQUIRED") chs.push(sc(r).error.challenge.challenge_id);
        if (r && !r.isError) orders.push(sc(r).order_id);
      } else if (orders.length) await h.call(u, rnd(2) ? "track_order" : "cancel_order", { order_id: pick(orders) });
    }
    h.injectCasFailures(0);
    const seen = (key: string) => h.codes.get(key) ?? 0;
    // The walk must actually reach the interesting outcomes, or it proves little.
    for (const key of ["place_order:OK", "place_order:RECONFIRMATION_REQUIRED", "place_order:CONFIRMATION_MISMATCH", "preview_order:OK", "add_to_cart:OK", "add_to_cart:DIET_CONFLICT"]) {
      assert.ok(seen(key) > 0, `walk ${seed} never reached ${key}: ${JSON.stringify(Object.fromEntries(h.codes))}`);
    }
    // Every committed order item was orderable by the oracle at placement (checked per step); re-assert ownership here.
    for (const o of h.journal.ord.values()) assert.ok(USERS.some((x) => x.userId === o.userId));
  });
}
