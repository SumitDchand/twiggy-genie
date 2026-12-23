/**
 * Regressions for Codex's CX-06 S2 findings (Claude). OUR tests. Each reproduces the reported counterexample on
 * the memory double; a second transaction holds a lock while the fake clock moves past a boundary.
 * D0001 veg ₹343 and D0013 veg ₹286 are both at R001 (Bengaluru).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import { LIMITS } from "../../src/domain/types.ts";
import { createCommerceService } from "../../src/domain/commerce.ts";
import { createCheckoutService } from "../../src/domain/checkout.ts";
import { validateSearch } from "../../src/domain/validate.ts";
import { INPUT_SCHEMAS, OUTPUT_SCHEMAS } from "../../src/mcp/schemas.ts";
import { CHECKOUT_OUTPUT_SCHEMAS } from "../../src/mcp/checkoutSchemas.ts";
import { check } from "../mcp/schemaLite.ts";
import { makeMemoryRepo } from "./memoryRepo.ts";

const root = new URL("../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const RESTAURANTS: Restaurant[] = json("twiggy_genie_v1/restaurants.json");
const DISHES: Dish[] = json("twiggy_genie_v1/dishes.json");
const FIX: Record<string, UserContext> = json("src/domain/examples/slice1.json").fixture_users;
const T0 = Date.UTC(2026, 11, 24, 12);
const VEG: UserContext = { ...FIX.u_example!, userId: "veg", allergens: [], budget: 3000 };

const tick = () => new Promise((r) => setImmediate(r));
const deferred = () => { let resolve!: () => void; const p = new Promise<void>((r) => (resolve = r)); return { p, resolve }; };

function world(user: UserContext = VEG) {
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: [user] });
  const clock = { ms: T0, now() { return new Date(this.ms); } };
  let n = 0;
  const co = createCheckoutService(repo, clock, () => `id-${++n}`);
  const cart = createCommerceService(repo);
  return { repo, clock, co, cart };
}
async function fill(w: ReturnType<typeof world>, u: UserContext) {
  for (const dish_id of ["D0001", "D0013"]) assert.ok((await w.cart.addToCart(u, { dish_id })).ok);
}
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

/** Holds `lock` in another transaction, starts `op` (which must wait), moves the clock by +1 ms, then releases. */
async function acrossLockWait<T>(w: ReturnType<typeof world>, lock: (tx: Parameters<Parameters<typeof w.repo.transaction>[0]>[0]) => Promise<unknown>, op: () => Promise<T>) {
  const gate = deferred();
  const holding = w.repo.transaction(async (tx) => { await lock(tx); await gate.p; });
  await tick();
  const pending = op();
  await tick();
  w.clock.ms += 1;
  gate.resolve();
  await holding;
  return pending;
}

test("X-01 CX-06 #1: placement that waits on the profile lock across the 10-min expiry → CONFIRMATION_EXPIRED, no writes", async () => {
  const w = world();
  await fill(w, VEG);
  const p = await w.co.previewOrder(VEG, { max_total: 629 });
  assert.ok(p.ok);
  w.clock.ms = T0 + 600_000 - 1;
  const r = await acrossLockWait(w, (tx) => tx.lockProfile(VEG.userId), () => w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id }));
  assert.equal(code(r), "CONFIRMATION_EXPIRED");
  assert.deepEqual(w.repo.counts(), { confirmations: 1, challenges: 0, orders: 0 });
  assert.equal((await w.repo.getCart(VEG.userId)).lines.length, 2, "cart not cleared");
});

test("X-02 CX-06 #1: placement that waits on the challenge lock across the 5-min challenge expiry → refused, no order", async () => {
  const u = { ...VEG, budget: 500 };
  const w = world(u);
  await fill(w, u);
  const p = await w.co.previewOrder(u, {});
  assert.ok(p.ok);
  const first = await w.co.placeOrder(u, { confirmation_id: p.value.confirmation_id });
  assert.equal(code(first), "RECONFIRMATION_REQUIRED");
  const ch = first.ok ? "" : first.error.challenge!.challenge_id;
  w.clock.ms = T0 + 300_000 - 1;
  const r = await acrossLockWait(w, (tx) => tx.lockChallenge(ch), () => w.co.placeOrder(u, { confirmation_id: p.value.confirmation_id, challenge_id: ch }));
  assert.equal(code(r), "CHALLENGE_INVALID");
  assert.equal(w.repo.counts().orders, 0);
});

test("X-03 CX-06 #1: cancel that waits on the order lock past ACCEPTED → NOT_CANCELLABLE", async () => {
  const w = world();
  assert.ok((await w.cart.addToCart(VEG, { dish_id: "D0001" })).ok);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  const o = await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  assert.ok(o.ok);
  w.clock.ms = T0 + 120_000 - 1;
  const r = await acrossLockWait(w, (tx) => tx.lockOrder(o.value.order_id), () => w.co.cancelOrder(VEG, { order_id: o.value.order_id }));
  assert.equal(code(r), "NOT_CANCELLABLE");
  assert.equal((await w.repo.getOrder(o.value.order_id))!.cancelledAt, null);
});

test("X-04 CX-06 #1: preview TTL starts after the lock wait (expires_at = time after locks + 10 min)", async () => {
  const w = world();
  await fill(w, VEG);
  const p = await acrossLockWait(w, (tx) => tx.lockProfile(VEG.userId), () => w.co.previewOrder(VEG, {}));
  assert.ok(p.ok);
  assert.equal(p.value.expires_at, new Date(T0 + 1 + 600_000).toISOString());
});

test("X-05 CX-06 #2: equal-total repricing (₹343→344, ₹286→285) → CONFIRMATION_MISMATCH total; ID not consumed", async () => {
  const w = world();
  await fill(w, VEG);
  const p = await w.co.previewOrder(VEG, { max_total: 629 });
  assert.ok(p.ok);
  w.repo.setDishPrice("D0001", 344);
  w.repo.setDishPrice("D0013", 285);
  const r = await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  assert.equal(code(r), "CONFIRMATION_MISMATCH");
  assert.deepEqual(r.ok ? null : r.error.details?.changed, ["total"]);
  assert.equal(w.repo.counts().orders, 0);
  w.repo.setDishPrice("D0001", 343);
  w.repo.setDishPrice("D0013", 286);
  assert.equal(code(await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id })), "OK");
});

test("X-06 CX-06 #3: query length counts code points in both schema and domain; mixed error+success outputs are rejected", () => {
  for (const [n, ok] of [[101, true], [LIMITS.MAX_QUERY_LENGTH, true], [LIMITS.MAX_QUERY_LENGTH + 1, false]] as const) { // 101 = Codex's case (202 UTF-16 units)
    const q = "🥗".repeat(n);
    assert.equal(check(INPUT_SCHEMAS.search_restaurants as Record<string, unknown>, { query: q }).length === 0, ok, `schema ${n}`);
    assert.equal(validateSearch({ query: q }).ok, ok, `domain ${n}`);
  }
  const mixed = { error: { code: "NOT_FOUND", message: "test" }, total: 10 };
  assert.notDeepEqual(check(OUTPUT_SCHEMAS.view_cart as Record<string, unknown>, mixed), []);
  assert.notDeepEqual(check(CHECKOUT_OUTPUT_SCHEMAS.track_order as Record<string, unknown>, { ...mixed, order_id: "o" }), []);
  assert.deepEqual(check(OUTPUT_SCHEMAS.view_cart as Record<string, unknown>, { error: { code: "NOT_FOUND", message: "x" } }), []);
});

test("X-07 CX-06: if the owner vanishes before the conflict refresh, no lockCart runs (no cart FK write)", async () => {
  const base = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: [VEG] }, { casFailures: 1 });
  let gone = false, cartLocksAfterGone = 0;
  const repo = {
    ...base,
    transaction: <T>(fn: Parameters<typeof base.transaction<T>>[0]) => base.transaction<T>((tx) => {
      const isRefresh = gone;
      return fn({
        ...tx,
        lockProfile: async (u: string) => (isRefresh ? null : tx.lockProfile(u)),
        lockCart: async (u: string) => { if (isRefresh) cartLocksAfterGone++; return tx.lockCart(u); },
        saveCart: async (u: string, v: number, l: Parameters<typeof tx.saveCart>[2]) => { const ok = await tx.saveCart(u, v, l); if (!ok) gone = true; return ok; },
      });
    }),
  };
  const r = await createCommerceService(repo).addToCart(VEG, { dish_id: "D0001", quantity: 1, mode: "set", expected_version: 0 });
  assert.equal(code(r), "CART_CONFLICT");
  assert.equal(r.ok ? 1 : r.error.current_cart, undefined, "no snapshot for a vanished owner");
  assert.equal(cartLocksAfterGone, 0);
});

test("X-08 CX-09: a stored cart mixing restaurants (D0001 R001 + D0613 R025) is refused at preview and at placement; nothing created, consumed or cleared", async () => {
  const w = world();
  assert.ok((await w.cart.addToCart(VEG, { dish_id: "D0001" })).ok);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  // Inject the inconsistent row directly (not reachable through add_to_cart).
  const cur = await w.repo.getCart(VEG.userId);
  assert.ok(await w.repo.saveCart(VEG.userId, cur.version, [{ dishId: "D0001", quantity: 1 }, { dishId: "D0613", quantity: 1 }]));
  const pre = await w.co.previewOrder(VEG, {});
  assert.equal(code(pre), "DIFFERENT_RESTAURANT");
  const place = await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  assert.equal(code(place), "DIFFERENT_RESTAURANT");
  assert.deepEqual(w.repo.counts(), { confirmations: 1, challenges: 0, orders: 0 });
  assert.equal((await w.repo.getCart(VEG.userId)).lines.length, 2, "cart not cleared");
  // A fresh mixed cart at version 0 (Codex's exact repro) is refused too.
  const w2 = world();
  assert.ok(await w2.repo.saveCart(VEG.userId, 0, [{ dishId: "D0001", quantity: 1 }, { dishId: "D0613", quantity: 1 }]));
  assert.equal(code(await w2.co.previewOrder(VEG, {})), "DIFFERENT_RESTAURANT");
  assert.equal(w2.repo.counts().confirmations, 0);
});
