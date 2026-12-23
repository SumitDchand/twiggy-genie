/**
 * S2 checkout on REAL Postgres (Claude). OUR tests. Each case runs in a fresh disposable schema
 * (tg_test_<uuid>, dropped afterwards) inside the loopback twiggy_test database only, same guard as Codex's
 * tests/db/postgres.test.ts. Catalog: the v1 dataset rows; users: synthetic fixtures. No dev DB, no tokens.
 * Skipped unless TEST_DATABASE_URL is set. Not in the offline glob:
 *   node --test --test-timeout=120000 tests/domain/checkoutPostgres.pg.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import { createCommerceService } from "../../src/domain/commerce.ts";
import { createCheckoutService } from "../../src/domain/checkout.ts";
import type { PoolClient } from "pg";
import { openPool } from "../../src/db/pool.ts";
import { postgresRepo, transactionRepo } from "../../src/db/postgres.ts";
import { postgresCheckoutRepo } from "../../src/checkout-store/postgres.ts";

const root = new URL("../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const RESTAURANTS: Restaurant[] = JSON.parse(read("twiggy_genie_v1/restaurants.json"));
const DISHES: Dish[] = JSON.parse(read("twiggy_genie_v1/dishes.json"));
const FIX: Record<string, UserContext> = JSON.parse(read("src/domain/examples/slice1.json")).fixture_users;
const T0 = Date.UTC(2026, 11, 24, 12);
const VEG: UserContext = { ...FIX.u_example!, userId: "pg_veg", allergens: [], budget: 3000 };
const NV: UserContext = { ...FIX.u_nonveg_blr!, userId: "pg_nv", budget: 3000 };
const OTHER: UserContext = { ...FIX.u_nonveg_blr!, userId: "pg_other", budget: 3000 };
const TIGHT: UserContext = { ...VEG, userId: "pg_tight", budget: 500 }; // ₹629 > budget → reconfirmation
const skip = process.env.TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set (needs loopback twiggy_test)";

function testUrl() {
  const raw = process.env.TEST_DATABASE_URL!;
  const u = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(u.protocol) || u.hostname !== "127.0.0.1" || u.pathname !== "/twiggy_test" || u.search || u.hash) {
    throw new Error("Only loopback twiggy_test is allowed");
  }
  return raw;
}

async function isolated(run: (w: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const url = testUrl();
  const schema = "tg_test_" + randomUUID().replaceAll("-", "");
  const admin = openPool(url);
  try {
    assert.equal((await admin.query("SELECT current_database() AS name")).rows[0].name, "twiggy_test");
    await admin.query("CREATE SCHEMA " + schema);
    const pool = openPool(url, schema);
    try {
      assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);
      await run(await setup(pool));
    } finally {
      await pool.end();
      await admin.query("DROP SCHEMA " + schema + " CASCADE");
    }
  } finally { await admin.end(); }
}

async function setup(pool: ReturnType<typeof openPool>) {
  await pool.query(read("src/db/schema.sql"));
  await pool.query(read("src/checkout-store/schema.sql"));
  await pool.query("INSERT INTO tg_restaurants (id, data) SELECT r->>'id', r FROM jsonb_array_elements($1::jsonb) r", [JSON.stringify(RESTAURANTS)]);
  await pool.query("INSERT INTO tg_dishes (id, restaurant_id, data) SELECT d->>'id', d->>'restaurant_id', d FROM jsonb_array_elements($1::jsonb) d", [JSON.stringify(DISHES)]);
  for (const u of [VEG, NV, OTHER, TIGHT]) await pool.query("INSERT INTO tg_users (id, profile) VALUES ($1, $2::jsonb)", [u.userId, JSON.stringify(u)]);
  const clock = { ms: T0, now() { return new Date(this.ms); } };
  let n = 0;
  const s1 = postgresRepo(pool);
  const repo = postgresCheckoutRepo(pool, s1, transactionRepo);
  const co = createCheckoutService(repo, clock, () => `pg-${++n}`);
  const cart = createCommerceService(repo);
  const count = async (t: string) => Number((await pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n);
  const fill = async (u: UserContext, lines: [string, number][]) => {
    for (const [dish_id, quantity] of lines) { const r = await cart.addToCart(u, { dish_id, quantity }); assert.ok(r.ok, `${dish_id}: ${r.ok ? "" : r.error.code}`); }
  };
  return { pool, clock, repo, co, cart, count, fill };
}
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

test("PG-01 happy path: preview → place → track → cancel; one used confirmation, one order, cart cleared", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1], ["D0013", 1]]);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  assert.equal(p.value.total, 629);
  const o = await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  assert.ok(o.ok, code(o));
  assert.equal((await w.repo.getCart(VEG.userId)).lines.length, 0);
  assert.equal(await w.count("tg_orders"), 1);
  assert.equal((await w.pool.query("SELECT used_at FROM tg_confirmations")).rows[0].used_at !== null, true);
  w.clock.ms += 60_000;
  const t = await w.co.trackOrder(VEG, { order_id: o.value.order_id });
  assert.ok(t.ok && t.value.status === "ACCEPTED");
  const c = await w.co.cancelOrder(VEG, { order_id: o.value.order_id });
  assert.ok(c.ok && c.value.status === "CANCELLED");
}));

test("PG-02 concurrency: two simultaneous placements of one confirmation → exactly one order, the other CONFIRMATION_USED", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1]]);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  const rs = await Promise.all([1, 2].map(() => w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id })));
  assert.deepEqual(rs.map(code).sort(), ["CONFIRMATION_USED", "OK"]);
  assert.equal(await w.count("tg_orders"), 1);
}));

test("PG-03 reconfirmation above ₹2,000: committed challenge, concurrent first calls share it (C2), then one order", { skip }, () => isolated(async (w) => {
  await w.fill(NV, [["D0001", 5], ["D0002", 1]]);
  const p = await w.co.previewOrder(NV, {});
  assert.ok(p.ok && p.value.total === 2001);
  const firsts = await Promise.all([1, 2].map(() => w.co.placeOrder(NV, { confirmation_id: p.value.confirmation_id })));
  assert.deepEqual(firsts.map(code), ["RECONFIRMATION_REQUIRED", "RECONFIRMATION_REQUIRED"]);
  const ids = firsts.map((r) => (r.ok ? "" : r.error.challenge!.challenge_id));
  assert.equal(ids[0], ids[1]);
  assert.deepEqual([await w.count("tg_challenges"), await w.count("tg_orders")], [1, 0]);
  const ok = await w.co.placeOrder(NV, { confirmation_id: p.value.confirmation_id, challenge_id: ids[0] });
  assert.ok(ok.ok, code(ok));
  assert.equal(await w.count("tg_orders"), 1);
}));

test("PG-04 expiry: exactly 10 min after preview → CONFIRMATION_EXPIRED; nothing consumed", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1]]);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  w.clock.ms += 600_000;
  assert.equal(code(await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id })), "CONFIRMATION_EXPIRED");
  assert.equal((await w.pool.query("SELECT used_at FROM tg_confirmations")).rows[0].used_at, null);
}));

test("PG-05 stale cart, profile and equal-total repricing → CONFIRMATION_MISMATCH; confirmation not consumed", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1], ["D0013", 1]]);
  let p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  await w.pool.query(`UPDATE tg_dishes SET data = jsonb_set(data, '{price}', to_jsonb((data->>'price')::int + CASE id WHEN 'D0001' THEN 1 ELSE -1 END)) WHERE id IN ('D0001','D0013')`);
  let r = await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  assert.deepEqual([code(r), r.ok ? null : r.error.details?.changed], ["CONFIRMATION_MISMATCH", ["total"]]);
  await w.pool.query(`UPDATE tg_dishes SET data = jsonb_set(data, '{price}', to_jsonb((data->>'price')::int - CASE id WHEN 'D0001' THEN 1 ELSE -1 END)) WHERE id IN ('D0001','D0013')`);
  await w.fill(VEG, [["D0001", 1]]);
  r = await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  assert.deepEqual(r.ok ? null : r.error.details?.changed, ["cart"]);
  p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  await w.pool.query(`UPDATE tg_users SET profile = jsonb_set(profile, '{profileVersion}', '2') WHERE id = $1`, [VEG.userId]);
  r = await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  assert.deepEqual(r.ok ? null : r.error.details?.changed, ["profile"]);
  assert.equal(Number((await w.pool.query("SELECT count(*) FILTER (WHERE used_at IS NOT NULL)::int AS n FROM tg_confirmations")).rows[0].n), 0);
  assert.equal(await w.count("tg_orders"), 0);
}));

test("PG-06 restaurant closes after preview → RESTAURANT_CLOSED, no order", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1]]);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  await w.pool.query(`UPDATE tg_restaurants SET data = jsonb_set(data, '{is_open}', 'false') WHERE id = 'R001'`);
  assert.equal(code(await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id })), "RESTAURANT_CLOSED");
  assert.equal(await w.count("tg_orders"), 0);
}));

test("PG-07 isolation: another user's confirmation is INVALID; their order is NOT_FOUND for track and cancel", { skip }, () => isolated(async (w) => {
  await w.fill(NV, [["D0001", 1]]);
  await w.fill(OTHER, [["D0001", 1]]);
  const p = await w.co.previewOrder(NV, {});
  assert.ok(p.ok);
  assert.equal(code(await w.co.placeOrder(OTHER, { confirmation_id: p.value.confirmation_id })), "CONFIRMATION_INVALID");
  const o = await w.co.placeOrder(NV, { confirmation_id: p.value.confirmation_id });
  assert.ok(o.ok);
  assert.equal(code(await w.co.trackOrder(OTHER, { order_id: o.value.order_id })), "NOT_FOUND");
  assert.equal(code(await w.co.cancelOrder(OTHER, { order_id: o.value.order_id })), "NOT_FOUND");
  assert.equal((await w.repo.getCart(OTHER.userId)).lines.length, 1, "other cart untouched");
}));

test("PG-08 storage invariants: a second order for one confirmation and a cross-user challenge are rejected by the schema", { skip }, () => isolated(async (w) => {
  await w.fill(NV, [["D0001", 1]]);
  const p = await w.co.previewOrder(NV, {});
  assert.ok(p.ok);
  const o = await w.co.placeOrder(NV, { confirmation_id: p.value.confirmation_id });
  assert.ok(o.ok);
  await assert.rejects(w.pool.query(`INSERT INTO tg_orders SELECT 'dup', user_id, confirmation_id, restaurant_id, restaurant_name, items, total, delivery, prep_minutes, travel_minutes, eta_minutes, placed_at, NULL FROM tg_orders`), /unique|duplicate/i);
  await assert.rejects(w.pool.query(`INSERT INTO tg_challenges VALUES ('x', $1, $2, '["ABOVE_2000"]', now(), now() + interval '1 minute', NULL)`, [p.value.confirmation_id, OTHER.userId]), /foreign key/i);
}));

test("PG-09 a failed conditional write during placement rolls back everything; the same confirmation then works", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1]]);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  let fail = true;
  const s1 = postgresRepo(w.pool);
  const flaky = postgresCheckoutRepo(w.pool, s1, async (db) => {
    const tx = transactionRepo(db);
    return { ...tx, saveCart: async (...a: Parameters<typeof tx.saveCart>) => (fail ? ((fail = false), false) : tx.saveCart(...a)) };
  });
  const co = createCheckoutService(flaky, w.clock, () => "pg-flaky");
  assert.equal(code(await co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id })), "CART_CONFLICT");
  assert.deepEqual([await w.count("tg_orders"), (await w.pool.query("SELECT used_at FROM tg_confirmations")).rows[0].used_at], [0, null]);
  assert.equal(code(await w.co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id })), "OK");
}));

/* ---- CX-14 catalog race on real Postgres: a dedicated client holds a lock; we poll pg_blocking_pids, no sleeps ---- */

/** Promise.withResolvers equivalent (not in the configured TS lib): resolves once; later calls are no-ops. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

async function holder(pool: ReturnType<typeof openPool>, sql: string, values: unknown[]) {
  const c = await pool.connect();
  await c.query("BEGIN");
  await c.query(sql, values);
  const pid = Number((await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
  return { pid, async release() { try { await c.query("ROLLBACK"); } finally { c.release(); } } };
}
/** Resolves once some backend is blocked by `pid` (or, with `blockedPid`, once that backend is blocked at all). */
async function blockedBy(pool: ReturnType<typeof openPool>, q: { by?: number; blockedPid?: number }) {
  for (let i = 0; i < 500; i++) {
    const r = q.by !== undefined
      ? await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [q.by])
      : await pool.query("SELECT cardinality(pg_blocking_pids($1::int))::int AS n", [q.blockedPid]);
    if (Number(r.rows[0].n) > 0) return;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("expected a lock wait that never happened");
}
const OFFSET = `UPDATE tg_dishes SET data = jsonb_set(data, '{price}', to_jsonb(CASE id WHEN 'D0001' THEN 344 ELSE 285 END)) WHERE id IN ('D0001','D0013')`;
async function untouched(w: Awaited<ReturnType<typeof setup>>, u: UserContext, cid: string, orders = 0) {
  assert.equal(await w.count("tg_orders"), orders, "no order created");
  assert.equal((await w.pool.query("SELECT used_at FROM tg_confirmations WHERE id = $1", [cid])).rows[0].used_at, null, "confirmation not consumed");
  assert.equal(Number((await w.pool.query("SELECT count(*)::int AS n FROM tg_lines WHERE user_id = $1", [u.userId])).rows[0].n), 2, "cart not cleared");
}

test("PG-10 prices offset (343→344, 286→285) while placement waits on the confirmation row lock → CONFIRMATION_MISMATCH total; nothing consumed", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1], ["D0013", 1]]);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  const cid = p.value.confirmation_id;
  const h = await holder(w.pool, "SELECT id FROM tg_confirmations WHERE id = $1 FOR UPDATE", [cid]);
  let pending;
  try {
    pending = w.co.placeOrder(VEG, { confirmation_id: cid });
    await blockedBy(w.pool, { by: h.pid });
    await w.pool.query(OFFSET); // commits: nothing holds the catalog yet
  } finally { await h.release(); }
  const r = await pending!;
  assert.deepEqual([code(r), r.ok ? null : r.error.details?.changed], ["CONFIRMATION_MISMATCH", ["total"]]);
  await untouched(w, VEG, cid);
}));

test("PG-11 restaurant closes while the reconfirmed placement waits on the challenge row lock → RESTAURANT_CLOSED; challenge and confirmation unused", { skip }, () => isolated(async (w) => {
  await w.fill(TIGHT, [["D0001", 1], ["D0013", 1]]);
  const p = await w.co.previewOrder(TIGHT, {});
  assert.ok(p.ok);
  const cid = p.value.confirmation_id;
  const first = await w.co.placeOrder(TIGHT, { confirmation_id: cid });
  assert.equal(code(first), "RECONFIRMATION_REQUIRED");
  const chId = first.ok ? "" : first.error.challenge!.challenge_id;
  const h = await holder(w.pool, "SELECT id FROM tg_challenges WHERE id = $1 FOR UPDATE", [chId]);
  let pending;
  try {
    pending = w.co.placeOrder(TIGHT, { confirmation_id: cid, challenge_id: chId });
    await blockedBy(w.pool, { by: h.pid });
    await w.pool.query(`UPDATE tg_restaurants SET data = jsonb_set(data, '{is_open}', 'false') WHERE id = 'R001'`);
  } finally { await h.release(); }
  assert.equal(code(await pending!), "RESTAURANT_CLOSED");
  await untouched(w, TIGHT, cid);
  assert.equal((await w.pool.query("SELECT used_at FROM tg_challenges WHERE id = $1", [chId])).rows[0].used_at, null, "challenge not consumed");
}));

test("PG-12 catalog held THROUGH placement: an UPDATE issued mid-placement blocks until commit; the order keeps the bound prices", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1], ["D0013", 1]]);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  const reached = deferred(), gate = deferred();
  const paused: typeof w.repo = { ...w.repo, transaction: (fn) => w.repo.transaction((tx) => fn({ ...tx, async insertOrder(o) { reached.resolve(); await gate.promise; return tx.insertOrder(o); } })) };
  const co = createCheckoutService(paused, w.clock, () => "pg-late");
  const placing = co.placeOrder(VEG, { confirmation_id: p.value.confirmation_id });
  // Bounded: if placement returns before reaching insertOrder, fail instead of waiting forever.
  const early = await Promise.race([reached.promise.then(() => null), placing.then((r) => r)]);
  assert.equal(early, null, "placement must reach insertOrder while holding the catalog locks");
  // placement now holds FOR SHARE on R001, D0001, D0013
  // pg's Pool.connect is overloaded (its last, callback form returns void), so name the client type explicitly.
  let updater: PoolClient | undefined;
  let update: Promise<unknown> | undefined;
  try {
    const client: PoolClient = await w.pool.connect();
    updater = client;
    const pid = Number((await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    update = client.query(OFFSET);
    await blockedBy(w.pool, { blockedPid: pid });
    assert.equal((await w.pool.query("SELECT (data->>'price')::int AS p FROM tg_dishes WHERE id = 'D0001'")).rows[0].p, 343, "price unchanged mid-placement");
    gate.resolve();
    const o = await placing;
    assert.ok(o.ok, code(o));
    assert.deepEqual(o.value.items.map((i) => [i.dish_id, i.unit_price]), [["D0001", 343], ["D0013", 286]]);
    await update;
  } finally { gate.resolve(); updater?.release(); await placing.catch(() => {}); }
  assert.equal((await w.pool.query("SELECT (data->>'price')::int AS p FROM tg_dishes WHERE id = 'D0001'")).rows[0].p, 344, "update applied after commit");
  assert.deepEqual((await w.pool.query("SELECT total FROM tg_orders")).rows.map((r) => r.total), [629]);
}));

/* ---- CX-18 on real Postgres: the SECOND line moves to another open restaurant during a lock wait ---- */

const MOVE_D0013 = `UPDATE tg_dishes SET restaurant_id = 'R007', data = jsonb_set(data, '{restaurant_id}', '"R007"') WHERE id = 'D0013'`;

test("PG-13 D0013 moves to R007 while placement waits on the confirmation row lock → DIFFERENT_RESTAURANT; nothing consumed", { skip }, () => isolated(async (w) => {
  await w.fill(VEG, [["D0001", 1], ["D0013", 1]]);
  const p = await w.co.previewOrder(VEG, {});
  assert.ok(p.ok);
  const cid = p.value.confirmation_id;
  const h = await holder(w.pool, "SELECT id FROM tg_confirmations WHERE id = $1 FOR UPDATE", [cid]);
  let pending;
  try {
    pending = w.co.placeOrder(VEG, { confirmation_id: cid });
    await blockedBy(w.pool, { by: h.pid });
    await w.pool.query(MOVE_D0013); // commits: placement has not reached lockCatalog yet
  } finally { await h.release(); }
  assert.equal(code(await pending!), "DIFFERENT_RESTAURANT");
  await untouched(w, VEG, cid);
}));

test("PG-14 D0013 moves while the reconfirmed placement waits on the challenge row lock → DIFFERENT_RESTAURANT; challenge unused", { skip }, () => isolated(async (w) => {
  await w.fill(TIGHT, [["D0001", 1], ["D0013", 1]]);
  const p = await w.co.previewOrder(TIGHT, {});
  assert.ok(p.ok);
  const cid = p.value.confirmation_id;
  const first = await w.co.placeOrder(TIGHT, { confirmation_id: cid });
  assert.equal(code(first), "RECONFIRMATION_REQUIRED");
  const chId = first.ok ? "" : first.error.challenge!.challenge_id;
  const h = await holder(w.pool, "SELECT id FROM tg_challenges WHERE id = $1 FOR UPDATE", [chId]);
  let pending;
  try {
    pending = w.co.placeOrder(TIGHT, { confirmation_id: cid, challenge_id: chId });
    await blockedBy(w.pool, { by: h.pid });
    await w.pool.query(MOVE_D0013);
  } finally { await h.release(); }
  assert.equal(code(await pending!), "DIFFERENT_RESTAURANT");
  await untouched(w, TIGHT, cid);
  assert.equal((await w.pool.query("SELECT used_at FROM tg_challenges WHERE id = $1", [chId])).rows[0].used_at, null, "challenge not consumed");
}));

