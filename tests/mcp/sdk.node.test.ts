/**
 * Real MCP SDK round trip (Claude). OUR test. @modelcontextprotocol/client 2.6.0 → StreamableHTTPClientTransport →
 * handleMcpRequest (gate + SDK server) in-process via the client's fetch hook: no port, no network, memory store.
 * Not covered here: Next route, Postgres, Inspector, a hosted URL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import { BRIEF_TOOL_NAMES } from "../../src/domain/types.ts";
import { createCommerceService } from "../../src/domain/commerce.ts";
import { createCheckoutService } from "../../src/domain/checkout.ts";
import { createMcpToolHandler } from "../../src/mcp/registry.ts";
import { createMcpRoute, handleMcpRequest } from "../../src/mcp/sdkServer.ts";
import { makeMemoryRepo } from "../domain/memoryRepo.ts";

const root = new URL("../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const RESTAURANTS: Restaurant[] = json("twiggy_genie_v1/restaurants.json");
const DISHES: Dish[] = json("twiggy_genie_v1/dishes.json");
const FIX: Record<string, UserContext> = json("src/domain/examples/slice1.json").fixture_users;
const ORIGIN = "http://127.0.0.1:3000";
const TOKENS: Record<string, string> = { "tok-nv": "u_nonveg_blr", "tok-veg": "u_example" };

function server() {
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: Object.values(FIX) });
  const clock = { ms: Date.UTC(2026, 11, 24, 12), now() { return new Date(this.ms); } };
  const tools = createMcpToolHandler({ commerce: createCommerceService(repo), checkout: createCheckoutService(repo, clock) });
  const auth = { async resolveBearer(t: string) { const id = TOKENS[t]; return id ? structuredClone(FIX[id]!) : null; } };
  const requests: Request[] = [];
  const fetchHook = async (url: string | URL, init?: RequestInit) => {
    const req = new Request(url, init);
    requests.push(req.clone());
    return handleMcpRequest(req, { allowedOrigins: new Set([ORIGIN]), auth, tools });
  };
  return { repo, clock, fetchHook, requests };
}

async function connect(fetchHook: (u: string | URL, i?: RequestInit) => Promise<Response>, token: string) {
  const client = new Client({ name: "twiggy-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: fetchHook as never,
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read dynamic tool JSON
type SC = Record<string, any>;

test("SDK-01 a real SDK client lists exactly the eight tools with our schemas and annotations", async () => {
  const s = server();
  const c = await connect(s.fetchHook, "tok-nv");
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [...BRIEF_TOOL_NAMES].sort());
  const place = tools.find((t) => t.name === "place_order")!;
  assert.deepEqual((place.inputSchema as SC).required, ["confirmation_id"]);
  assert.equal((place.inputSchema as SC).additionalProperties, false);
  assert.equal(place.annotations?.destructiveHint, true);
  assert.ok(place.outputSchema, "outputSchema advertised");
  await c.close();
});

test("SDK-02 full checkout over the SDK: add → preview → place (₹2,001 challenge) → track → cancel", async () => {
  const s = server();
  const c = await connect(s.fetchHook, "tok-nv");
  const call = async (name: string, args: SC = {}) => (await c.callTool({ name, arguments: args })) as SC;
  for (const [dish_id, quantity] of [["D0001", 5], ["D0002", 1]] as const) assert.equal((await call("add_to_cart", { dish_id, quantity })).isError, false);
  const p = await call("preview_order");
  assert.equal(p.structuredContent.total, 2001);
  const first = await call("place_order", { confirmation_id: p.structuredContent.confirmation_id });
  assert.equal(first.isError, true);
  assert.equal(first.structuredContent.error.code, "RECONFIRMATION_REQUIRED");
  assert.equal(s.repo.counts().orders, 0);
  const ok = await call("place_order", { confirmation_id: p.structuredContent.confirmation_id, challenge_id: first.structuredContent.error.challenge.challenge_id });
  assert.equal(ok.isError, false, JSON.stringify(ok).slice(0, 300));
  const id = ok.structuredContent.order_id;
  assert.equal((await call("track_order", { order_id: id })).structuredContent.status, "PLACED");
  assert.equal((await call("cancel_order", { order_id: id })).structuredContent.status, "CANCELLED");
  assert.equal(s.repo.counts().orders, 1);
  await c.close();
});

test("SDK-03 domain errors arrive as isError tool results; restrictions hold over the wire", async () => {
  const s = server();
  const c = await connect(s.fetchHook, "tok-veg");
  const r = (await c.callTool({ name: "add_to_cart", arguments: { dish_id: "D0002" } })) as SC;
  assert.equal(r.isError, true);
  assert.equal(r.structuredContent.error.code, "DIET_CONFLICT");
  assert.match(r.content[0].text, /^DIET_CONFLICT: /);
  const e = (await c.callTool({ name: "preview_order", arguments: {} })) as SC;
  assert.equal(e.structuredContent.error.code, "CART_EMPTY");
  await c.close();
});

test("SDK-04 schema-invalid arguments get the domain's structured VALIDATION (not SDK text); cart unchanged; unknown tool rejected", async () => {
  const s = server();
  const c = await connect(s.fetchHook, "tok-nv");
  for (const args of [{ dish_id: "D0001", user_id: "u_example" }, { dish_id: "D0001", quantity: "9" }, { dish_id: "D0001", price: 1 }, {}]) {
    const r = (await c.callTool({ name: "add_to_cart", arguments: args })) as SC;
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.equal(r.structuredContent.error.code, "VALIDATION", JSON.stringify(args));
  }
  const p = (await c.callTool({ name: "place_order", arguments: { confirmation_id: "x", approved: true } })) as SC;
  assert.equal(p.structuredContent.error.code, "VALIDATION");
  assert.equal((await s.repo.getCart("u_nonveg_blr")).version, 0);
  await assert.rejects(c.callTool({ name: "drop_tables", arguments: {} }));
  await c.close();
});

test("SDK-07 K4: thrown store/auth errors are redacted, logged without detail, never retried", async () => {
  const SECRET = "postgres://user:hunter2@db/secret";
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: Object.values(FIX) });
  let saves = 0;
  const failing = { ...repo, transaction: async () => { saves++; throw new Error(SECRET); } };
  const logs: string[] = [];
  const clock = { now: () => new Date(Date.UTC(2026, 11, 24, 12)) };
  const tools = createMcpToolHandler({ commerce: createCommerceService(failing), checkout: createCheckoutService(failing, clock) });
  const auth = { async resolveBearer(t: string) { if (t === "tok-boom") throw new Error(SECRET); return t === "tok-nv" ? structuredClone(FIX.u_nonveg_blr!) : null; } };
  const hook = async (u: string | URL, i?: RequestInit) => handleMcpRequest(new Request(u, i), { allowedOrigins: new Set([ORIGIN]), auth, tools, log: (m) => logs.push(m) });
  const c = await connect(hook, "tok-nv");
  const r = (await c.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } })) as SC;
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /^INTERNAL: /);
  assert.equal(saves, 1, "no retry of an uncertain write");
  await c.close();
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const res = await hook(`${ORIGIN}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer tok-boom" }, body });
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text).error, { code: -32603, message: "Internal error" });
  for (const out of [text, JSON.stringify(r), ...logs]) assert.doesNotMatch(out, /hunter2|postgres:\/\//);
  assert.ok(logs.length >= 2 && logs.every((l) => l.startsWith("[mcp] ")));
});

test("SDK-08 actual body bytes are capped: 1,000,001 bytes with no Content-Length → 413, nothing executed", async () => {
  const s = server();
  const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_to_cart", arguments: { dish_id: "D0001" } } }).padEnd(1_000_001, " ");
  const stream = new ReadableStream({ start(ctl) { ctl.enqueue(new TextEncoder().encode(big)); ctl.close(); } });
  const res = await s.fetchHook(`${ORIGIN}/mcp`, { method: "POST", body: stream, duplex: "half", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer tok-nv", "mcp-protocol-version": "2025-11-25" } } as RequestInit);
  assert.equal(res.status, 413);
  assert.equal((await s.repo.getCart("u_nonveg_blr")).version, 0);
});

test("SDK-05 the gate runs before the SDK: bad token 401, foreign Origin 403, GET 405", async () => {
  const s = server();
  await assert.rejects(connect(s.fetchHook, "tok-wrong"));
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const h = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer tok-nv" };
  assert.equal((await s.fetchHook(`${ORIGIN}/mcp`, { method: "POST", headers: { ...h, origin: "https://evil.example" }, body })).status, 403);
  assert.equal((await s.fetchHook(`${ORIGIN}/mcp`, { method: "GET", headers: h })).status, 405);
  assert.equal((await s.fetchHook(`${ORIGIN}/mcp`, { method: "POST", headers: { ...h, authorization: "Bearer nope" }, body })).status, 401);
});

test("SDK-06 createMcpRoute: checkout:true serves 8 tools; the default lists only S1; a store without S2 ports fails checkout closed", async () => {
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: Object.values(FIX) });
  const auth = { async resolveBearer(t: string) { return t === "tok-nv" ? structuredClone(FIX.u_nonveg_blr!) : null; } };
  const clock = { now: () => new Date(Date.UTC(2026, 11, 24, 12)) };
  const env = { APP_ORIGIN: ORIGIN };
  const full = createMcpRoute({ repo, auth, clock }, { env, checkout: true });
  const c1 = await connect((u, i) => full(new Request(u, i)), "tok-nv");
  assert.equal((await c1.listTools()).tools.length, 8);
  await c1.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } });
  assert.equal(((await c1.callTool({ name: "preview_order", arguments: {} })) as SC).isError, false);
  await c1.close();

  const s1 = createMcpRoute({ repo, auth, clock }, { env }); // default: S1 only
  const c3 = await connect((u, i) => s1(new Request(u, i)), "tok-nv");
  assert.deepEqual((await c3.listTools()).tools.map((t) => t.name).sort(), ["add_to_cart", "get_menu", "search_restaurants", "view_cart"]);
  await assert.rejects(c3.callTool({ name: "place_order", arguments: { confirmation_id: "x" } }));
  await c3.close();

  const s1Only: Partial<ReturnType<typeof makeMemoryRepo>> = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: Object.values(FIX) });
  delete s1Only.getOrder;
  const logs: string[] = [];
  const partial = createMcpRoute({ repo: s1Only as never, auth, clock }, { env, checkout: true, log: (m) => logs.push(m) });
  const c2 = await connect((u, i) => partial(new Request(u, i)), "tok-nv");
  assert.equal(((await c2.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } })) as SC).isError, false);
  const p = (await c2.callTool({ name: "preview_order", arguments: {} })) as SC;
  assert.equal(p.isError, true);
  assert.match(p.content[0].text, /^INTERNAL: /);
  await c2.close();

  const bad = createMcpRoute({ repo, auth, clock }, { env: { APP_ORIGIN: "https://*.example" }, log: () => {} });
  assert.equal((await bad(new Request(`${ORIGIN}/mcp`, { method: "POST" }))).status, 500);
});
