/**
 * Regressions for Codex's R7 catalog-race finding (CX-14 note) (Claude). OUR tests, memory double.
 * Before the fix, placement read the catalog before waiting on the confirmation or challenge lock and reused that
 * view. So a restaurant closed, or prices changed (343→344 / 286→285, same total), during the wait still placed the
 * order and cleared the cart. Now the catalog is share-locked LAST and held to commit, and the view is rebuilt after it.
 * D0001 veg ₹343 and D0013 veg ₹286 are both at R001 (Bengaluru).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import type { CheckoutRepo, CheckoutTxRepo } from "../../src/domain/checkout-types.ts";
import { createCommerceService } from "../../src/domain/commerce.ts";
import { createCheckoutService } from "../../src/domain/checkout.ts";
import { makeMemoryRepo } from "./memoryRepo.ts";

const root = new URL("../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const RESTAURANTS: Restaurant[] = json("twiggy_genie_v1/restaurants.json");
const DISHES: Dish[] = json("twiggy_genie_v1/dishes.json");
const FIX: Record<string, UserContext> = json("src/domain/examples/slice1.json").fixture_users;
const T0 = Date.UTC(2026, 11, 24, 12);
const VEG: UserContext = { ...FIX.u_example!, userId: "veg", allergens: [], budget: 3000 };
const TIGHT: UserContext = { ...VEG, userId: "tight", budget: 500 }; // ₹629 > budget → reconfirmation

const tick = () => new Promise((r) => setImmediate(r));
const deferred = () => { let resolve!: () => void; const p = new Promise<void>((r) => (resolve = r)); return { p, resolve }; };
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);
type Tx = CheckoutTxRepo;

function world(user: UserContext) {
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

/** Holds `lock` in another transaction, starts `op` (which must block on it), applies `change`, then releases. */
async function changeDuringWait<T>(w: ReturnType<typeof world>, lock: (tx: Tx) => Promise<unknown>, op: () => Promise<T>, change: () => void) {
  const gate = deferred();
  const holding = w.repo.transaction(async (tx) => { await lock(tx); await gate.p; });
  await tick();
  const pending = op();
  await tick(); await tick();
  change();
  gate.resolve();
  await holding;
  return pending;
}

const CHANGES = {
  closed: { apply: (w: ReturnType<typeof world>) => w.repo.setRestaurantOpen("R001", false), expect: ["RESTAURANT_CLOSED", undefined] },
  offsetPrices: { apply: (w: ReturnType<typeof world>) => { w.repo.setDishPrice("D0001", 344); w.repo.setDishPrice("D0013", 285); }, expect: ["CONFIRMATION_MISMATCH", ["total"]] },
} as const;

/** Nothing consumed, created or cleared, compared with the state just before the attempt. */
async function assertUntouched(w: ReturnType<typeof world>, u: UserContext, before: ReturnType<typeof w.repo.counts>, cid: string, label: string) {
  assert.deepEqual(w.repo.counts(), before, `${label}: no confirmation, challenge or order created`);
  const tx = await w.repo.transaction(async (t) => ({ conf: await t.lockConfirmation(cid) }));
  assert.equal(tx.conf!.usedAt, null, `${label}: confirmation not consumed`);
  assert.deepEqual((await w.repo.getCart(u.userId)).lines.map((l) => l.dishId), ["D0001", "D0013"], `${label}: cart not cleared`);
}

for (const [name, ch] of Object.entries(CHANGES)) {
  test(`K-01 ${name} while placement waits on the CONFIRMATION lock → ${ch.expect[0]}; nothing consumed, created or cleared`, async () => {
    const w = world(VEG);
    await fill(w, VEG);
    const p = await w.co.previewOrder(VEG, {});
    assert.ok(p.ok);
    const cid = p.value.confirmation_id;
    const before = w.repo.counts();
    const r = await changeDuringWait(w, (tx) => tx.lockConfirmation(cid), () => w.co.placeOrder(VEG, { confirmation_id: cid }), () => ch.apply(w));
    assert.equal(code(r), ch.expect[0]);
    if (ch.expect[1]) assert.deepEqual(r.ok ? null : r.error.details?.changed, ch.expect[1]);
    await assertUntouched(w, VEG, before, cid, name);
  });

  test(`K-02 ${name} while the reconfirmed placement waits on the CHALLENGE lock → ${ch.expect[0]}; challenge and confirmation not consumed`, async () => {
    const w = world(TIGHT);
    await fill(w, TIGHT);
    const p = await w.co.previewOrder(TIGHT, {});
    assert.ok(p.ok);
    const cid = p.value.confirmation_id;
    const first = await w.co.placeOrder(TIGHT, { confirmation_id: cid });
    assert.equal(code(first), "RECONFIRMATION_REQUIRED");
    const chId = first.ok ? "" : first.error.challenge!.challenge_id;
    const before = w.repo.counts();
    const r = await changeDuringWait(w, (tx) => tx.lockChallenge(chId), () => w.co.placeOrder(TIGHT, { confirmation_id: cid, challenge_id: chId }), () => ch.apply(w));
    assert.equal(code(r), ch.expect[0]);
    await assertUntouched(w, TIGHT, before, cid, name);
    const still = await w.repo.transaction((t) => t.lockChallenge(chId));
    assert.equal(still!.usedAt, null, `${name}: challenge not consumed`);
  });

  test(`K-03 ${name} while a FIRST over-budget attempt waits on the open challenge's lock → ${ch.expect[0]}; no new challenge issued`, async () => {
    const w = world(TIGHT);
    await fill(w, TIGHT);
    const p = await w.co.previewOrder(TIGHT, {});
    assert.ok(p.ok);
    const cid = p.value.confirmation_id;
    const first = await w.co.placeOrder(TIGHT, { confirmation_id: cid });
    const chId = first.ok ? "" : first.error.challenge!.challenge_id;
    const before = w.repo.counts();
    const r = await changeDuringWait(w, (tx) => tx.lockChallenge(chId), () => w.co.placeOrder(TIGHT, { confirmation_id: cid }), () => ch.apply(w));
    assert.equal(code(r), ch.expect[0]);
    await assertUntouched(w, TIGHT, before, cid, name);
  });
}

test("K-04 catalog stays valid THROUGH placement: an update started mid-placement waits for commit; the order keeps the bound prices", async () => {
  const w = world(VEG);
  await fill(w, VEG);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  // Pause placement after its catalog lock, just before the order insert.
  const reached = deferred(), gate = deferred();
  const paused: CheckoutRepo = {
    ...w.repo,
    transaction: (fn) => w.repo.transaction((tx) => fn({ ...tx, async insertOrder(o) { reached.resolve(); await gate.p; return tx.insertOrder(o); } })),
  };
  const co = createCheckoutService(paused, w.clock, () => "late-1");
  const placing = co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  await reached.p;
  let updated = false;
  const update = w.repo.updateCatalog({ restaurantOpen: ["R001", false], dishPrices: [["D0001", 344], ["D0013", 285]] }).then(() => { updated = true; });
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(updated, false, "catalog update blocked while placement holds the catalog lock");
  assert.equal((await w.repo.getDish("D0001"))!.price, 343, "prices unchanged mid-placement");
  gate.resolve();
  const o = await placing;
  assert.ok(o.ok, code(o));
  assert.deepEqual(o.value.items.map((i) => [i.dish_id, i.unit_price]), [["D0001", 343], ["D0013", 286]]);
  assert.equal(o.value.total, 629);
  await update;
  assert.equal(updated, true);
  assert.equal((await w.repo.getDish("D0001"))!.price, 344, "update applied after commit");
  assert.equal((await w.repo.getRestaurant("R001"))!.is_open, false);
});

test("K-05 an update that commits while placement waits on its CATALOG lock is seen: refused, nothing consumed", async () => {
  const w = world(VEG);
  await fill(w, VEG);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  const cid = p.value.confirmation_id;
  const before = w.repo.counts();
  // Another transaction holds the catalog rows (like an in-flight UPDATE); placement must block on lockCatalog.
  const gate = deferred();
  const holding = w.repo.transaction(async (tx) => { await tx.lockCatalog("R001", ["D0001", "D0013"]); await gate.p; });
  await tick();
  const pending = w.co.placeOrder(VEG, { confirmation_id: cid });
  await tick(); await tick();
  w.repo.setDishPrice("D0001", 344); w.repo.setDishPrice("D0013", 285); // the holder's change, visible at its commit
  gate.resolve();
  await holding;
  const r = await pending;
  assert.deepEqual([code(r), r.ok ? null : r.error.details?.changed], ["CONFIRMATION_MISMATCH", ["total"]]);
  await assertUntouched(w, VEG, before, cid, "catalog wait");
});

test("K-06 control: with no catalog change, the same lock waits still place exactly one order at the bound prices", async () => {
  const w = world(VEG);
  await fill(w, VEG);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  const cid = p.value.confirmation_id;
  const r = await changeDuringWait(w, (tx) => tx.lockConfirmation(cid), () => w.co.placeOrder(VEG, { confirmation_id: cid }), () => {});
  assert.ok(r.ok, code(r));
  assert.equal(r.value.total, 629);
  assert.equal(w.repo.counts().orders, 1);
});

/* ---- CX-18: a dish (not only the first line) moves to another open restaurant during a lock wait ---- */

const MOVES = {
  secondLine: { apply: (w: ReturnType<typeof world>) => w.repo.setDishRestaurant("D0013", "R007"), expect: "DIFFERENT_RESTAURANT" },
  firstLine: { apply: (w: ReturnType<typeof world>) => w.repo.setDishRestaurant("D0001", "R007"), expect: "DIFFERENT_RESTAURANT" },
  bothLines: { apply: (w: ReturnType<typeof world>) => { w.repo.setDishRestaurant("D0001", "R007"); w.repo.setDishRestaurant("D0013", "R007"); }, expect: "CONFIRMATION_MISMATCH" },
} as const;

for (const [name, mv] of Object.entries(MOVES)) {
  test(`M-01 ${name} moved to R007 while placement waits on the CONFIRMATION lock → ${mv.expect}; nothing consumed, created or cleared`, async () => {
    const w = world(VEG);
    await fill(w, VEG);
    const p = await w.co.previewOrder(VEG, {});
    assert.ok(p.ok);
    const cid = p.value.confirmation_id;
    const before = w.repo.counts();
    const r = await changeDuringWait(w, (tx) => tx.lockConfirmation(cid), () => w.co.placeOrder(VEG, { confirmation_id: cid }), () => mv.apply(w));
    assert.equal(code(r), mv.expect);
    if (mv.expect === "CONFIRMATION_MISMATCH") assert.deepEqual(r.ok ? null : r.error.details?.changed, ["cart"]);
    await assertUntouched(w, VEG, before, cid, name);
  });

  test(`M-02 ${name} moved while the reconfirmed placement waits on the CHALLENGE lock → ${mv.expect}; challenge not consumed`, async () => {
    const w = world(TIGHT);
    await fill(w, TIGHT);
    const p = await w.co.previewOrder(TIGHT, {});
    assert.ok(p.ok);
    const cid = p.value.confirmation_id;
    const first = await w.co.placeOrder(TIGHT, { confirmation_id: cid });
    const chId = first.ok ? "" : first.error.challenge!.challenge_id;
    const before = w.repo.counts();
    const r = await changeDuringWait(w, (tx) => tx.lockChallenge(chId), () => w.co.placeOrder(TIGHT, { confirmation_id: cid, challenge_id: chId }), () => mv.apply(w));
    assert.equal(code(r), mv.expect);
    await assertUntouched(w, TIGHT, before, cid, name);
    assert.equal((await w.repo.transaction((t) => t.lockChallenge(chId)))!.usedAt, null);
  });
}

test("M-03 first over-budget attempt: D0013 moved during the confirmation wait → refused and NO challenge issued", async () => {
  const w = world(TIGHT);
  await fill(w, TIGHT);
  const p = await w.co.previewOrder(TIGHT, {});
  assert.ok(p.ok);
  const cid = p.value.confirmation_id;
  const before = w.repo.counts();
  const r = await changeDuringWait(w, (tx) => tx.lockConfirmation(cid), () => w.co.placeOrder(TIGHT, { confirmation_id: cid }), () => w.repo.setDishRestaurant("D0013", "R007"));
  assert.equal(code(r), "DIFFERENT_RESTAURANT");
  await assertUntouched(w, TIGHT, before, cid, "first attempt");
});

test("M-04 CX-18 exact repro: reads that report D0013 at R007 only AFTER lockCatalog → refused, both lines kept", async () => {
  const w = world(VEG);
  await fill(w, VEG);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  const cid = p.value.confirmation_id;
  const before = w.repo.counts();
  const moved: CheckoutRepo = {
    ...w.repo,
    transaction: (fn) => w.repo.transaction((tx) => {
      let locked = false;
      return fn({
        ...tx,
        async lockCatalog(rid, ids) { await tx.lockCatalog(rid, ids); locked = true; },
        async getDish(id) { const d = await tx.getDish(id); return d && locked && id === "D0013" ? { ...d, restaurant_id: "R007" } : d; },
      });
    }),
  };
  const r = await createCheckoutService(moved, w.clock, () => "m4").placeOrder(VEG, { confirmation_id: cid });
  assert.equal(code(r), "DIFFERENT_RESTAURANT");
  await assertUntouched(w, VEG, before, cid, "post-lock read");
});

