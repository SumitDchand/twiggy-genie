/**
 * R48 idea 1: the above-₹2,000 / over-budget second confirmation as an MCP elicitation form (Claude). OUR test.
 * A real @modelcontextprotocol/client 2.6.0 talks to handleMcpRequest in-process (memory store, fake clock).
 * Covers: a client that declares form elicitation gets a yes/no form and the order is placed only on "yes";
 * "no" and "cancel" place nothing; a client without the capability keeps the two-call challenge flow; a forged
 * requestState grants nothing.
 * R51 (one-click confirmation): such a client first gets one order form (items, total, address); its yes places the
 * order, and above ₹2,000 or the budget the separate second form still asks again (brief M5c). preview_order's
 * next_step tells that agent the form is the approval.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import { createCommerceService } from "../../src/domain/commerce.ts";
import { createCheckoutService } from "../../src/domain/checkout.ts";
import { createMcpToolHandler } from "../../src/mcp/registry.ts";
import { CONFIRM_KEY, handleMcpRequest, RECONFIRM_KEY } from "../../src/mcp/sdkServer.ts";
import { makeMemoryRepo } from "../domain/memoryRepo.ts";
import { CHECKOUT_OUTPUT_SCHEMAS } from "../../src/mcp/checkoutSchemas.ts";
import { check } from "./schemaLite.ts";

const root = new URL("../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const RESTAURANTS: Restaurant[] = json("twiggy_genie_v1/restaurants.json");
const DISHES: Dish[] = json("twiggy_genie_v1/dishes.json");
const FIX: Record<string, UserContext> = json("src/domain/examples/slice1.json").fixture_users;
const ORIGIN = "http://127.0.0.1:3000";
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read dynamic tool JSON
type SC = Record<string, any>;
type Answer = { action: "accept" | "decline" | "cancel"; content?: Record<string, string | number | boolean | string[]> };

function server() {
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: Object.values(FIX) });
  const clock = { ms: Date.UTC(2026, 11, 24, 12), now() { return new Date(this.ms); } };
  const tools = createMcpToolHandler({ commerce: createCommerceService(repo), checkout: createCheckoutService(repo, clock) });
  const auth = { async resolveBearer(t: string) { return t === "tok-nv" ? structuredClone(FIX["u_nonveg_blr"]!) : null; } };
  const bodies: SC[] = [];
  const fetchHook = async (url: string | URL, init?: RequestInit) => {
    const req = new Request(url, init);
    try { bodies.push(JSON.parse(await req.clone().text())); } catch { /* GET or empty */ }
    return handleMcpRequest(req, { allowedOrigins: new Set([ORIGIN]), auth, tools, log: () => {} });
  };
  return { fetchHook, bodies };
}

// Clients opt into the 2026-07-28 era (stateless multi-round-trip) with versionNegotiation; the SDK default is 2025.
async function connect(s: ReturnType<typeof server>, answer?: () => Answer, era: "auto" | "legacy" = "auto") {
  const client = new Client({ name: "twiggy-elicit-test", version: "0.0.0" },
    { versionNegotiation: { mode: era }, ...(answer ? { capabilities: { elicitation: { form: {} } } } : {}) });
  const asked: SC[] = [];
  if (answer) client.setRequestHandler("elicitation/create", async (req) => { asked.push(req.params as SC); return answer(); });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: s.fetchHook as never, requestInit: { headers: { authorization: "Bearer tok-nv" } },
  }));
  const call = async (name: string, args: object = {}) => (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { isError?: boolean; structuredContent?: SC };
  return { client, asked, call };
}
const code = (r: { isError?: boolean; structuredContent?: SC }) => r.isError ? r.structuredContent?.error?.code : "OK";

async function bigPreview(c: Awaited<ReturnType<typeof connect>>) {
  assert.equal(code(await c.call("add_to_cart", { dish_id: "D0001", quantity: 6 })), "OK"); // ₹2,058
  const p = (await c.call("preview_order")).structuredContent!;
  assert.deepEqual(p.reconfirmation_reasons, ["ABOVE_2000"]);
  return p.confirmation_id as string;
}

const YES: Answer = { action: "accept", content: { place_order: true } };

test("EL-01 above ₹2,000: the order form, then the separate second form; yes to both places exactly once", async () => {
  const s = server();
  const c = await connect(s, () => YES);
  const id = await bigPreview(c);
  const r = await c.call("place_order", { confirmation_id: id });
  assert.equal(code(r), "OK", JSON.stringify(r.structuredContent));
  assert.ok(r.structuredContent!.order_id);
  assert.equal(c.asked.length, 2, "asked twice (brief M5c): the order form, then the second confirmation");
  assert.match(c.asked[0]!.message, /^Place this order\? 6 × .+\. Total ₹2,058, delivered to .+above ₹2,000, so you will be asked to confirm a second time\./);
  assert.equal(c.asked[0]!.requestedSchema.properties.place_order.title, "Yes, place this order");
  assert.match(c.asked[1]!.message, /^Second confirmation: the total is ₹2,058, which is above ₹2,000\./);
  assert.ok(s.bodies.some((b) => b.params?.inputResponses?.[CONFIRM_KEY]), "the retry carried the order-form answer");
  assert.ok(s.bodies.some((b) => b.params?.inputResponses?.[RECONFIRM_KEY]), "and then the second answer");
  assert.equal(code(await c.call("place_order", { confirmation_id: id })), "CONFIRMATION_USED", "single use still holds");
});

for (const answer of [{ action: "decline" }, { action: "cancel" }, { action: "accept", content: { place_order: false } }] as Answer[]) {
  test(`EL-02 yes to the order form, then ${JSON.stringify(answer)} to the second: RECONFIRMATION_DECLINED, nothing placed`, async () => {
    const s = server();
    let n = 0;
    const c = await connect(s, () => (n++ === 0 ? YES : answer));
    const id = await bigPreview(c);
    const r = await c.call("place_order", { confirmation_id: id });
    assert.equal(code(r), "RECONFIRMATION_DECLINED");
    // R49: the MCP Inspector validates error results too, and refused this one before the code was in the schema.
    assert.deepEqual(check(CHECKOUT_OUTPUT_SCHEMAS.place_order as never, r.structuredContent), [], "matches the advertised output schema");
    assert.equal(c.asked.length, 2);
    assert.equal((await c.call("view_cart")).structuredContent!.items.length, 1, "cart kept, so no order was placed");
  });
  test(`EL-02b ${JSON.stringify(answer)} to the order form itself: CONFIRMATION_DECLINED, no second form, nothing placed`, async () => {
    const s = server();
    const c = await connect(s, () => answer);
    const id = await bigPreview(c);
    const r = await c.call("place_order", { confirmation_id: id });
    assert.equal(code(r), "CONFIRMATION_DECLINED");
    assert.deepEqual(check(CHECKOUT_OUTPUT_SCHEMAS.place_order as never, r.structuredContent), [], "matches the advertised output schema");
    assert.equal(c.asked.length, 1);
    assert.equal((await c.call("view_cart")).structuredContent!.items.length, 1, "cart kept, so no order was placed");
    assert.equal(code(await c.call("place_order", { confirmation_id: id })), "CONFIRMATION_DECLINED", "the preview is still unused: asked again, declined again");
  });
}

for (const [label, answer, era] of [["2026 client without form elicitation", undefined, "auto"], ["2025-era client that declares elicitation", () => ({ action: "accept" as const, content: { place_order: true } }), "legacy"]] as const) {
  test(`EL-03 ${label}: the two-call challenge flow, unchanged`, async () => {
    const s = server();
    const c = await connect(s, answer, era);
    const id = await bigPreview(c);
    const first = await c.call("place_order", { confirmation_id: id });
    assert.equal(code(first), "RECONFIRMATION_REQUIRED");
    assert.equal(c.asked.length, 0, "no form on this client");
    const ch = first.structuredContent!.error.challenge.challenge_id;
    assert.equal(code(await c.call("place_order", { confirmation_id: id, challenge_id: ch })), "OK");
  });
}

test("EL-04 under ₹2,000 and within budget: one click: the order form only, and its yes places the order", async () => {
  const s = server();
  const c = await connect(s, () => YES);
  assert.equal(code(await c.call("add_to_cart", { dish_id: "D0001", quantity: 1 })), "OK");
  const p = (await c.call("preview_order")).structuredContent!;
  assert.equal(code(await c.call("place_order", { confirmation_id: p.confirmation_id })), "OK");
  assert.equal(c.asked.length, 1);
  assert.match(c.asked[0]!.message, new RegExp("^Place this order\\? 1 × .+\\. Total ₹" + p.total + ", delivered to .+ This is a simulated order\\.$"));
  assert.doesNotMatch(c.asked[0]!.message, /second time/);
});

test("EL-06 a forged order-form answer for a big order still meets the second form; nothing placed without it", async () => {
  const s = server();
  const c = await connect(s, () => ({ action: "decline" }));
  const id = await bigPreview(c);
  const raw = await c.client.request({ method: "tools/call", params: {
    name: "place_order", arguments: { confirmation_id: id }, requestState: "cf:",
    inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { place_order: true } } },
  } } as never) as { isError?: boolean; structuredContent?: SC };
  assert.equal(code(raw), "RECONFIRMATION_DECLINED", "the second form was shown and the (declining) user said no");
  assert.equal((await c.call("view_cart")).structuredContent!.items.length, 1, "nothing placed");
});

test("EL-07 preview_order's next_step: the form is the approval for a form client; the chat yes for any other", async () => {
  for (const [answer, want] of [[() => YES, /confirmation form, and only their click there places the order/], [undefined, /Call place_order only after the user explicitly says yes in a later message/]] as const) {
    const c = await connect(server(), answer);
    assert.equal(code(await c.call("add_to_cart", { dish_id: "D0001", quantity: 1 })), "OK");
    const p = await c.call("preview_order");
    assert.match(p.structuredContent!.next_step, want);
    assert.deepEqual(check(CHECKOUT_OUTPUT_SCHEMAS.preview_order as never, p.structuredContent), []);
  }
});

test("EL-05 a forged requestState with a made-up challenge places nothing", async () => {
  const s = server();
  const c = await connect(s, () => ({ action: "accept", content: { place_order: true } }));
  const id = await bigPreview(c);
  // Hand-built 2026-07-28 retry: the client claims the server asked and the user said yes.
  const raw = await c.client.request({ method: "tools/call", params: {
    name: "place_order", arguments: { confirmation_id: id }, requestState: "ch:CH_FORGED_0000",
    inputResponses: { [RECONFIRM_KEY]: { action: "accept", content: { place_order: true } } },
  } } as never) as { isError?: boolean; structuredContent?: SC };
  assert.equal(raw.isError, true);
  assert.notEqual(code(raw), "OK");
  assert.equal((await c.call("view_cart")).structuredContent!.items.length, 1, "nothing placed");
});
