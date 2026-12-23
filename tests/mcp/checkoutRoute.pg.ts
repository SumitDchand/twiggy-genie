/**
 * S2 route integration on REAL Postgres (Claude). OUR test. It exercises the full in-process stack:
 * the MCP SDK client 2.6.0 talks to createMcpRoute(rt, { checkout: true }) through an injected fetch
 * (no port, no network). The route uses eval bearer auth, Codex's postgresRepo and transactionRepo, and
 * Claude's postgresCheckoutRepo — the same composition as `checkoutRuntime` in src/server/runtime.ts.
 * runtime.ts itself is NOT imported, because it binds to DATABASE_URL (the dev DB).
 *
 * Isolation: each case gets a fresh disposable schema (tg_test_<uuid>) in the loopback twiggy_test database
 * only, dropped afterwards. Users are fresh synthetic eval identities. Their bearers exist only in that
 * schema, stay in memory and are never printed; they disappear with the schema. Fake clock. No dev DB.
 * The public /mcp route stays S1-only; this test does not change it.
 *
 * Skipped unless TEST_DATABASE_URL is set. Not in the offline glob:
 *   node --test --test-timeout=120000 tests/mcp/checkoutRoute.pg.ts   (named outside both the Vitest and offline globs)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Dish, Restaurant } from "../../src/domain/types.ts";
import { BRIEF_TOOL_NAMES, S1_TOOL_NAMES } from "../../src/domain/types.ts";
import { openPool } from "../../src/db/pool.ts";
import { postgresEvalStore, postgresRepo, transactionRepo } from "../../src/db/postgres.ts";
import { createEvalAuth } from "../../src/auth/eval.ts";
import { postgresCheckoutRepo } from "../../src/checkout-store/postgres.ts";
import { createMcpRoute } from "../../src/mcp/sdkServer.ts";

const root = new URL("../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const RESTAURANTS: Restaurant[] = JSON.parse(read("twiggy_genie_v1/restaurants.json"));
const DISHES: Dish[] = JSON.parse(read("twiggy_genie_v1/dishes.json"));
const ORIGIN = "http://127.0.0.1:3000";
const T0 = Date.UTC(2026, 11, 24, 12);
const MIN = 60_000;
const skip = process.env.TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set (needs loopback twiggy_test)";
const PROFILE = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 3000 };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read dynamic tool JSON
type SC = Record<string, any>;
type Call = { isError?: boolean; structuredContent?: unknown; content?: unknown };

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
    const clients: Client[] = [];
    try {
      assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);
      await run(await setup(pool, clients));
    } finally {
      for (const c of clients) await c.close().catch(() => {});
      await pool.end();
      await admin.query("DROP SCHEMA " + schema + " CASCADE");
    }
  } finally { await admin.end(); }
}

async function setup(pool: ReturnType<typeof openPool>, clients: Client[]) {
  await pool.query(read("src/db/schema.sql"));
  await pool.query(read("src/checkout-store/schema.sql"));
  await pool.query("INSERT INTO tg_restaurants (id, data) SELECT r->>'id', r FROM jsonb_array_elements($1::jsonb) r", [JSON.stringify(RESTAURANTS)]);
  await pool.query("INSERT INTO tg_dishes (id, restaurant_id, data) SELECT d->>'id', d->>'restaurant_id', d FROM jsonb_array_elements($1::jsonb) d", [JSON.stringify(DISHES)]);

  const clock = { ms: T0, now() { return new Date(this.ms); } };
  const s1 = postgresRepo(pool);
  const repo = postgresCheckoutRepo(pool, s1, transactionRepo);
  const auth = createEvalAuth(postgresEvalStore(pool), s1, clock);
  const rt = { repo, auth, clock };
  const logs: string[] = [];
  const env = { APP_ORIGIN: ORIGIN };
  const gated = createMcpRoute(rt, { env, log: (m) => logs.push(m) });                 // the public default: S1 only
  const full = createMcpRoute(rt, { env, checkout: true, log: (m) => logs.push(m) });  // staged S2

  /** A fresh synthetic eval identity in this schema. The bearer stays in memory and is never printed. */
  async function identity(profile: object = PROFILE) {
    const res = await auth.post(new Request(`${ORIGIN}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify(profile) }));
    assert.equal(res.status, 200, "token issued in the disposable schema");
    const { token } = await res.json() as { token: string };
    const user = await auth.resolveBearer(token);
    assert.ok(user, "bearer resolves");
    return { token, userId: user.userId };
  }
  async function connect(token: string, route = full) {
    const client = new Client({ name: "twiggy-route-pg", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      fetch: ((u: string | URL, i?: RequestInit) => route(new Request(u, i))) as never,
      requestInit: { headers: { authorization: `Bearer ${token}`, origin: ORIGIN } },
    }));
    clients.push(client);
    return client;
  }
  const call = async (c: Client, name: string, args: object = {}) => (await c.callTool({ name, arguments: args as Record<string, unknown> })) as Call;
  const one = async (sql: string, v: unknown[] = []) => (await pool.query(sql, v)).rows[0] as SC;
  const n = async (table: string, where = "TRUE", v: unknown[] = []) => Number((await one(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, v)).n);
  const cartRows = async (userId: string) => (await pool.query("SELECT dish_id, quantity FROM tg_lines WHERE user_id = $1 ORDER BY dish_id", [userId])).rows;
  return { pool, clock, auth, full, gated, logs, identity, connect, call, one, n, cartRows };
}

const sc = (r: Call): SC => r.structuredContent as SC;
const code = (r: Call) => (r.isError ? (sc(r)?.error?.code ?? "TOOL_ERROR") : "OK");
async function fill(w: Awaited<ReturnType<typeof setup>>, c: Client, lines: [string, number][]) {
  for (const [dish_id, quantity] of lines) assert.equal(code(await w.call(c, "add_to_cart", { dish_id, quantity })), "OK", dish_id);
}

test("RT-01 gate: the default route lists only the four S1 tools and refuses preview_order; checkout:true lists all eight", { skip }, () => isolated(async (w) => {
  const a = await w.identity();
  const pub = await w.connect(a.token, w.gated);
  assert.deepEqual((await pub.listTools()).tools.map((t) => t.name).sort(), [...S1_TOOL_NAMES].sort());
  const refused = await pub.callTool({ name: "preview_order", arguments: {} }).then((r) => (r as Call).isError === true, () => true);
  assert.ok(refused, "S2 tool not callable on the gated route");
  assert.equal(await w.n("tg_confirmations"), 0);
  const staged = await w.connect(a.token);
  assert.deepEqual((await staged.listTools()).tools.map((t) => t.name).sort(), [...BRIEF_TOOL_NAMES].sort());
}));

test("RT-02 journey over MCP: search → menu → add → preview → place → track → cancel; DB rows match every reply", { skip }, () => isolated(async (w) => {
  const a = await w.identity();
  const c = await w.connect(a.token);
  assert.ok(sc(await w.call(c, "search_restaurants", { query: "biryani" })).restaurants.length > 0);
  assert.ok(sc(await w.call(c, "get_menu", { restaurant_id: "R001" })).dishes.length > 0);
  await fill(w, c, [["D0001", 1], ["D0013", 1]]);

  const p = sc(await w.call(c, "preview_order", {}));
  assert.equal(p.total, 629);
  assert.deepEqual(p.reconfirmation_reasons, []);
  const conf = await w.one("SELECT user_id, total, used_at, expires_at, lines FROM tg_confirmations WHERE id = $1", [p.confirmation_id]);
  assert.equal(conf.user_id, a.userId);
  assert.equal(conf.total, 629);
  assert.equal(conf.used_at, null);
  assert.equal(new Date(conf.expires_at).getTime(), T0 + 10 * MIN);
  assert.deepEqual(conf.lines, [{ dishId: "D0001", quantity: 1, unitPrice: 343 }, { dishId: "D0013", quantity: 1, unitPrice: 286 }]);

  const placed = await w.call(c, "place_order", { confirmation_id: p.confirmation_id });
  assert.equal(code(placed), "OK");
  const o = sc(placed);
  assert.equal(o.status, "PLACED");
  const row = await w.one("SELECT user_id, confirmation_id, total, items FROM tg_orders WHERE id = $1", [o.order_id]);
  assert.deepEqual([row.user_id, row.confirmation_id, row.total], [a.userId, p.confirmation_id, 629]);
  assert.deepEqual(row.items.map((i: SC) => [i.dish_id, i.quantity, i.unit_price]), [["D0001", 1, 343], ["D0013", 1, 286]]);
  assert.notEqual((await w.one("SELECT used_at FROM tg_confirmations WHERE id = $1", [p.confirmation_id])).used_at, null, "confirmation consumed");
  assert.deepEqual(await w.cartRows(a.userId), [], "cart cleared");

  w.clock.ms += 1 * MIN;
  assert.equal(sc(await w.call(c, "track_order", { order_id: o.order_id })).order_id, o.order_id);
  const cancelled = await w.call(c, "cancel_order", { order_id: o.order_id });
  assert.equal(code(cancelled), "OK");
  assert.equal(sc(cancelled).status, "CANCELLED");
  assert.notEqual((await w.one("SELECT cancelled_at FROM tg_orders WHERE id = $1", [o.order_id])).cancelled_at, null);
  assert.equal(await w.n("tg_orders"), 1);
}));

test("RT-03 one-use confirmation: replay → CONFIRMATION_USED; two concurrent placements → exactly one order", { skip }, () => isolated(async (w) => {
  const a = await w.identity();
  const c1 = await w.connect(a.token);
  const c2 = await w.connect(a.token);
  await fill(w, c1, [["D0001", 1]]);
  const cid = sc(await w.call(c1, "preview_order", {})).confirmation_id;
  const results = await Promise.all([w.call(c1, "place_order", { confirmation_id: cid }), w.call(c2, "place_order", { confirmation_id: cid })]);
  assert.deepEqual(results.map(code).sort(), ["CONFIRMATION_USED", "OK"]);
  assert.equal(await w.n("tg_orders"), 1);
  assert.equal(code(await w.call(c1, "place_order", { confirmation_id: cid })), "CONFIRMATION_USED");
  assert.equal(await w.n("tg_orders"), 1);
}));

test("RT-04 above ₹2,000: first place → RECONFIRMATION_REQUIRED with a committed challenge and no order; the challenge then places once", { skip }, () => isolated(async (w) => {
  const a = await w.identity();
  const c = await w.connect(a.token);
  await fill(w, c, [["D0001", 6]]); // ₹2,058
  const p = sc(await w.call(c, "preview_order", {}));
  assert.deepEqual(p.reconfirmation_reasons, ["ABOVE_2000"]);
  const first = await w.call(c, "place_order", { confirmation_id: p.confirmation_id });
  assert.equal(code(first), "RECONFIRMATION_REQUIRED");
  const ch = sc(first).error.challenge;
  assert.ok(ch?.challenge_id);
  const stored = await w.one("SELECT user_id, confirmation_id, used_at FROM tg_challenges WHERE id = $1", [ch.challenge_id]);
  assert.deepEqual([stored.user_id, stored.confirmation_id, stored.used_at], [a.userId, p.confirmation_id, null], "challenge committed and bound");
  assert.equal(await w.n("tg_orders"), 0);
  assert.equal((await w.one("SELECT used_at FROM tg_confirmations WHERE id = $1", [p.confirmation_id])).used_at, null, "preview not consumed");
  const ok = await w.call(c, "place_order", { confirmation_id: p.confirmation_id, challenge_id: ch.challenge_id });
  assert.equal(code(ok), "OK");
  assert.equal(await w.n("tg_orders"), 1);
  assert.equal(code(await w.call(c, "place_order", { confirmation_id: p.confirmation_id, challenge_id: ch.challenge_id })), "CONFIRMATION_USED");
}));

test("RT-05 expiry and staleness: 10 min → CONFIRMATION_EXPIRED; price change, cart edit and closed restaurant all refuse without consuming", { skip }, () => isolated(async (w) => {
  const a = await w.identity();
  const c = await w.connect(a.token);
  await fill(w, c, [["D0001", 1], ["D0013", 1]]);
  let cid = sc(await w.call(c, "preview_order", {})).confirmation_id;
  w.clock.ms += 10 * MIN;
  assert.equal(code(await w.call(c, "place_order", { confirmation_id: cid })), "CONFIRMATION_EXPIRED");

  cid = sc(await w.call(c, "preview_order", {})).confirmation_id;
  await w.pool.query(`UPDATE tg_dishes SET data = jsonb_set(data, '{price}', to_jsonb((data->>'price')::int + CASE id WHEN 'D0001' THEN 1 ELSE -1 END)) WHERE id IN ('D0001','D0013')`);
  const priced = await w.call(c, "place_order", { confirmation_id: cid });
  assert.deepEqual([code(priced), sc(priced).error.details?.changed], ["CONFIRMATION_MISMATCH", ["total"]], "equal-total repricing caught");
  await w.pool.query(`UPDATE tg_dishes SET data = jsonb_set(data, '{price}', to_jsonb((data->>'price')::int - CASE id WHEN 'D0001' THEN 1 ELSE -1 END)) WHERE id IN ('D0001','D0013')`);

  await fill(w, c, [["D0002", 1]]);
  assert.equal(code(await w.call(c, "place_order", { confirmation_id: cid })), "CONFIRMATION_MISMATCH", "cart changed after preview");
  assert.equal(code(await w.call(c, "add_to_cart", { dish_id: "D0002", quantity: 0, mode: "set", expected_version: sc(await w.call(c, "view_cart", {})).version })), "OK");
  cid = sc(await w.call(c, "preview_order", {})).confirmation_id;
  await w.pool.query(`UPDATE tg_restaurants SET data = jsonb_set(data, '{is_open}', 'false') WHERE id = 'R001'`);
  assert.equal(code(await w.call(c, "place_order", { confirmation_id: cid })), "RESTAURANT_CLOSED");

  assert.equal(await w.n("tg_orders"), 0);
  assert.equal(await w.n("tg_confirmations", "used_at IS NOT NULL"), 0, "no confirmation consumed by a refusal");
  assert.equal((await w.cartRows(a.userId)).length, 2, "cart intact");
}));

test("RT-06 isolation: user B cannot place A's confirmation or see/cancel A's order; carts stay separate", { skip }, () => isolated(async (w) => {
  const a = await w.identity();
  const b = await w.identity();
  assert.notEqual(a.userId, b.userId);
  const ca = await w.connect(a.token);
  const cb = await w.connect(b.token);
  await fill(w, ca, [["D0001", 1]]);
  await fill(w, cb, [["D0013", 2]]);
  const cid = sc(await w.call(ca, "preview_order", {})).confirmation_id;
  assert.equal(code(await w.call(cb, "place_order", { confirmation_id: cid })), "CONFIRMATION_INVALID");
  assert.equal(await w.n("tg_orders"), 0);
  const o = sc(await w.call(ca, "place_order", { confirmation_id: cid }));
  assert.equal(code(await w.call(cb, "track_order", { order_id: o.order_id })), "NOT_FOUND");
  assert.equal(code(await w.call(cb, "cancel_order", { order_id: o.order_id })), "NOT_FOUND");
  assert.equal((await w.one("SELECT cancelled_at FROM tg_orders WHERE id = $1", [o.order_id])).cancelled_at, null);
  assert.deepEqual(await w.cartRows(b.userId), [{ dish_id: "D0013", quantity: 2 }], "B's cart untouched");
  assert.equal(sc(await w.call(cb, "view_cart", {})).items.length, 1);
}));

test("RT-07 failures: missing/revoked bearer → 401; invalid ids → VALIDATION; a storage error mid-placement rolls back and is redacted", { skip }, () => isolated(async (w) => {
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } } };
  const post = (headers: Record<string, string>) => w.full(new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", origin: ORIGIN, ...headers }, body: JSON.stringify(init) }));
  assert.equal((await post({})).status, 401);

  const gone = await w.identity();
  await w.auth.revoke(gone.token);
  assert.equal((await post({ authorization: `Bearer ${gone.token}` })).status, 401, "revoked bearer refused");

  const a = await w.identity();
  const c = await w.connect(a.token);
  for (const bad of ["x\u0000y", "'; DROP TABLE tg_orders; --", "Ｏ1"]) {
    assert.equal(code(await w.call(c, "place_order", { confirmation_id: bad })), "VALIDATION");
    assert.equal(code(await w.call(c, "track_order", { order_id: bad })), "VALIDATION");
  }

  await fill(w, c, [["D0001", 1]]);
  const cid = sc(await w.call(c, "preview_order", {})).confirmation_id;
  await w.pool.query(`CREATE FUNCTION tg_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected secret-ish failure'; END $$`);
  await w.pool.query("CREATE TRIGGER tg_fail_orders BEFORE INSERT ON tg_orders FOR EACH ROW EXECUTE FUNCTION tg_fail()");
  const failed = await w.call(c, "place_order", { confirmation_id: cid });
  assert.equal(failed.isError, true);
  assert.ok(!JSON.stringify(failed).includes("secret-ish"), "storage error text not exposed to the client");
  assert.ok(!w.logs.join("\n").includes("secret-ish"), "storage error text not logged");
  assert.equal(await w.n("tg_orders"), 0);
  assert.equal((await w.one("SELECT used_at FROM tg_confirmations WHERE id = $1", [cid])).used_at, null, "confirmation rolled back to unused");
  assert.deepEqual(await w.cartRows(a.userId), [{ dish_id: "D0001", quantity: 1 }], "cart rolled back");

  await w.pool.query("DROP TRIGGER tg_fail_orders ON tg_orders");
  assert.equal(code(await w.call(c, "place_order", { confirmation_id: cid })), "OK", "same confirmation works once storage recovers");
  assert.equal(await w.n("tg_orders"), 1);
}));
