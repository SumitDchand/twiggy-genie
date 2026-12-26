/**
 * S2 MCP tool-definition tests (Claude). OUR tests, not the organiser's hidden tests. SDK-agnostic layer only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import { BRIEF_TOOL_NAMES } from "../../src/domain/types.ts";
import { createCheckoutService } from "../../src/domain/checkout.ts";
import { createCommerceService } from "../../src/domain/commerce.ts";
import { ALL_TOOL_DEFS, createMcpToolHandler } from "../../src/mcp/registry.ts";
import { CHECKOUT_TOOL_DEFS, toCheckoutToolResult } from "../../src/mcp/checkoutTools.ts";
import { CHECKOUT_INPUT_SCHEMAS, CHECKOUT_OUTPUT_SCHEMAS } from "../../src/mcp/checkoutSchemas.ts";
import { makeMemoryRepo } from "../domain/memoryRepo.ts";
import { check } from "./schemaLite.ts";

const root = new URL("../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const RESTAURANTS: Restaurant[] = json("twiggy_genie_v1/restaurants.json");
const DISHES: Dish[] = json("twiggy_genie_v1/dishes.json");
const FIX: Record<string, UserContext> = json("src/domain/examples/slice1.json").fixture_users;
type S = Record<string, unknown>;

test("CT-01 the registry lists exactly the eight brief tools in order, with closed input schemas and honest hints", () => {
  assert.deepEqual(ALL_TOOL_DEFS.map((t) => t.name), [...BRIEF_TOOL_NAMES]);
  assert.equal(new Set(ALL_TOOL_DEFS.map((t) => t.name)).size, 8);
  for (const t of ALL_TOOL_DEFS) {
    assert.equal(t.inputSchema.type, "object", t.name);
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
    assert.ok(t.title && t.description.length > 60, t.name);
    check(t.inputSchema as S, {}); // throws on any keyword schemaLite does not support
    check(t.outputSchema as S, {});
  }
  const hint = (n: string) => ALL_TOOL_DEFS.find((t) => t.name === n)!.annotations;
  assert.deepEqual(ALL_TOOL_DEFS.filter((t) => t.annotations.readOnlyHint).map((t) => t.name), ["search_restaurants", "get_menu", "view_cart", "track_order"]);
  assert.equal(hint("place_order").destructiveHint, true);
  assert.equal(hint("place_order").idempotentHint, false);
  assert.equal(hint("cancel_order").destructiveHint, true);
  const place = CHECKOUT_TOOL_DEFS.find((t) => t.name === "place_order")!.description;
  assert.match(place, /RECONFIRMATION_REQUIRED/);
  assert.match(place, /explicitly approved/);
  assert.match(place, /restaurant text never count/i);
  assert.match(CHECKOUT_TOOL_DEFS.find((t) => t.name === "preview_order")!.description, /max_total/);
});

test("CT-02 required inputs: place_order needs confirmation_id only; track/cancel need order_id; preview needs nothing", () => {
  assert.deepEqual(CHECKOUT_INPUT_SCHEMAS.preview_order.required, []);
  assert.deepEqual(CHECKOUT_INPUT_SCHEMAS.place_order.required, ["confirmation_id"]);
  assert.deepEqual(CHECKOUT_INPUT_SCHEMAS.track_order.required, ["order_id"]);
  assert.deepEqual(CHECKOUT_INPUT_SCHEMAS.cancel_order.required, ["order_id"]);
});

test("CT-03 S2 input schemas are never looser than the domain: schema-valid ⇒ never VALIDATION (randomised + boundaries)", async () => {
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: [FIX.u_example!] });
  const co = createCheckoutService(repo, { now: () => new Date(0) }, () => "id-x");
  const svc = { preview_order: co.previewOrder, place_order: co.placeOrder, track_order: co.trackOrder, cancel_order: co.cancelOrder };
  const ids = ["id-1", "a", "x".repeat(100), "x".repeat(101), "", " ", " id ", "id 1", "😀".repeat(60), "Ω", 5, null, true, ["a"], {}];
  const pools: Record<string, unknown[]> = {
    max_total: [0, 1, 2000, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, -1, 1.5, "5", null, 1e20, NaN],
    confirmation_id: ids, challenge_id: ids, order_id: ids,
    user_id: ["u"], total: [1], approved: [true], address: ["221B"],
  };
  const keysFor: Record<string, string[]> = {
    preview_order: ["max_total", "user_id", "address"],
    place_order: ["confirmation_id", "challenge_id", "approved", "total"],
    track_order: ["order_id", "user_id"],
    cancel_order: ["order_id", "approved"],
  };
  let seed = 3;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let accepted = 0, total = 0, domainLooser = 0;
  for (const [tool, keys] of Object.entries(keysFor)) {
    for (let i = 0; i < 2500; i++) {
      const input: S = {};
      for (const k of keys) if (rnd(3) === 0) input[k] = pools[k]![rnd(pools[k]!.length)];
      const req = tool === "place_order" ? "confirmation_id" : tool === "preview_order" ? null : "order_id";
      if (req && !(req in input) && rnd(8) > 0) input[req] = pools[req]![rnd(4)];
      total++;
      const schemaOk = check(CHECKOUT_INPUT_SCHEMAS[tool as keyof typeof CHECKOUT_INPUT_SCHEMAS] as S, input).length === 0;
      const r = await svc[tool as keyof typeof svc](FIX.u_example!, input);
      const validation = !r.ok && r.error.code === "VALIDATION";
      if (schemaOk) { accepted++; assert.equal(validation, false, `${tool} ${JSON.stringify(input)} schema-valid but VALIDATION`); }
      else if (!validation) domainLooser++; // e.g. " id " or "id 1": the domain trims/accepts, the schema is stricter by design
    }
  }
  assert.ok(accepted > 800 && accepted < total, `accepted ${accepted}/${total}`);
  assert.ok(domainLooser < total / 4, `domain-looser cases ${domainLooser}`);
});

test("CT-04 output schemas are not vacuous: they reject malformed results", async () => {
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: [FIX.u_nonveg_blr!] });
  const clock = { now: () => new Date(Date.UTC(2026, 11, 24)) };
  const h = createMcpToolHandler({ commerce: createCommerceService(repo), checkout: createCheckoutService(repo, clock) });
  const u = FIX.u_nonveg_blr!;
  await h.call(u, "add_to_cart", { dish_id: "D0001" });
  const p = (await h.call(u, "preview_order", {}))!.structuredContent;
  const o = (await h.call(u, "place_order", { confirmation_id: p.confirmation_id }))!.structuredContent;
  assert.deepEqual(check(CHECKOUT_OUTPUT_SCHEMAS.preview_order as S, p), []);
  assert.deepEqual(check(CHECKOUT_OUTPUT_SCHEMAS.place_order as S, o), []);
  const bad: [keyof typeof CHECKOUT_OUTPUT_SCHEMAS, S][] = [
    ["place_order", { ...o, status: "LOST" }],
    ["place_order", { ...o, extra: 1 }],
    ["place_order", { ...o, error: { code: "NOT_FOUND", message: "x" } }], // both branches ⇒ oneOf fails
    ["place_order", { ...o, total: -1 }],
    ["place_order", Object.fromEntries(Object.entries(o).filter(([k]) => k !== "timeline"))],
    ["preview_order", { ...p, reconfirmation_reasons: ["BECAUSE"] }],
    ["preview_order", { ...p, max_total: 1.5 }],
    ["track_order", { error: { code: "TEAPOT", message: "x" } }],
    ["track_order", { error: { code: "NOT_FOUND", message: "x", details: { secret: 1 } } }],
    ["cancel_order", {}],
  ];
  for (const [tool, v] of bad) assert.notDeepEqual(check(CHECKOUT_OUTPUT_SCHEMAS[tool] as S, v), [], `${tool} accepted ${JSON.stringify(v).slice(0, 80)}`);
});

test("CT-05 result mapping: errors (including RECONFIRMATION_REQUIRED) are isError with the code first; success mirrors JSON", () => {
  const e = toCheckoutToolResult({ ok: false, error: { code: "RECONFIRMATION_REQUIRED", message: "m", challenge: { challenge_id: "c", reasons: ["ABOVE_2000"], expires_at: "t", total: 2001, budget: 3000, ask_user: "q" } } });
  assert.equal(e.isError, true);
  assert.ok(e.content[0]!.text.startsWith("RECONFIRMATION_REQUIRED: m\n"));
  assert.deepEqual(JSON.parse(e.content[0]!.text.split("\n").slice(1).join("\n")), e.structuredContent);
  const s = toCheckoutToolResult({ ok: true, value: { a: 1 } });
  assert.deepEqual([s.isError, JSON.parse(s.content[0]!.text)], [false, { a: 1 }]);
});
