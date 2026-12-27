/**
 * MCP tool-layer tests (Claude, src/mcp/**). Runner: node:test. OUR tests, not organizer hidden tests.
 * They exercise the SDK-agnostic layer only. The SDK, the Next route and real clients are covered by the SDK tests and the MCP Inspector checks (README).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import { S1_TOOL_NAMES } from "../../src/domain/types.ts";
import { createCommerceService } from "../../src/domain/commerce.ts";
import { validateAddToCart, validateGetMenu, validateSearch, validateViewCart } from "../../src/domain/validate.ts";
import { createToolHandler, TOOL_DEFS, toToolResult } from "../../src/mcp/tools.ts";
import type { ToolResult } from "../../src/mcp/tools.ts";
import { INPUT_SCHEMAS, OUTPUT_SCHEMAS } from "../../src/mcp/schemas.ts";
import { makeMemoryRepo } from "../domain/memoryRepo.ts";
import { check } from "./schemaLite.ts";

const root = new URL("../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const RESTAURANTS: Restaurant[] = json("twiggy_genie_v1/restaurants.json");
const DISHES: Dish[] = json("twiggy_genie_v1/dishes.json");
const EX = json("src/domain/examples/slice1.json");
const FIX: Record<string, UserContext> = EX.fixture_users;
const DX = EX.domain_examples;

const setup = () => {
  const repo = makeMemoryRepo({ restaurants: RESTAURANTS, dishes: DISHES, users: Object.values(FIX) });
  return { repo, h: createToolHandler(createCommerceService(repo)) };
};

/** Full examples carry expect.ok; summary/reference cases (expect_summary, "same as M-1") are successes. */
const expectsError = (c: { expect?: unknown }) => typeof c.expect === "object" && c.expect !== null && (c.expect as { ok: boolean }).ok === false;

function assertValidOutput(name: keyof typeof OUTPUT_SCHEMAS, r: ToolResult, label: string) {
  const errs = check(OUTPUT_SCHEMAS[name] as Record<string, unknown>, r.structuredContent);
  assert.deepEqual(errs, [], `${label}: ${errs.slice(0, 5).join("; ")}`);
  assert.equal(r.content.length, 1);
  assert.equal(r.content[0]!.type, "text");
  if (!r.isError) assert.deepEqual(JSON.parse(r.content[0]!.text), r.structuredContent, `${label}: text mirrors structuredContent`);
  else assert.ok(r.content[0]!.text.startsWith(`${(r.structuredContent.error as { code: string }).code}: `), label);
}

test("MT-01 exactly the four S1 tool names, each with closed object input and object output schemas", () => {
  assert.deepEqual(TOOL_DEFS.map((t) => t.name), [...S1_TOOL_NAMES]);
  for (const t of TOOL_DEFS) {
    assert.equal(t.inputSchema.type, "object", t.name);
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
    assert.equal(t.outputSchema.type, "object", t.name);
    assert.ok(t.description.length > 40 && t.title.length > 0, t.name);
    // Schemas must only use keywords the checker supports (check throws otherwise).
    check(t.inputSchema as Record<string, unknown>, {});
  }
  assert.equal(TOOL_DEFS.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name).join(), "add_to_cart");
  assert.match(TOOL_DEFS.find((t) => t.name === "get_menu")!.description, /untrusted/i);
});

test("MT-02 every oracle example routed through the tool layer yields schema-valid structuredContent", async () => {
  const { h, repo } = setup();
  let n = 0;
  for (const c of DX.search_restaurants) {
    const r = (await h.call(FIX[c.user]!, "search_restaurants", c.input))!;
    assert.equal(r.isError, expectsError(c), c.id);
    assertValidOutput("search_restaurants", r, c.id); n++;
  }
  for (const c of DX.get_menu) {
    const r = (await h.call(FIX[c.user]!, "get_menu", c.input))!;
    assert.equal(r.isError, expectsError(c), c.id);
    assertValidOutput("get_menu", r, c.id); n++;
  }
  // Every restaurant's menu for every fixture user (5 × 120 = 600 calls): covers closed, unserved and held profiles.
  for (const u of Object.values(FIX)) for (const rest of RESTAURANTS) {
    assertValidOutput("get_menu", (await h.call(u, "get_menu", { restaurant_id: rest.id }))!, `${u.userId}/${rest.id}`); n++;
  }
  const sc = DX.add_to_cart_scenario_u_example;
  // Positive scenario needs a profile without allergies. Keep the original tag conflict on step 5.
  const unrestricted = { ...FIX.u_example!, userId: "cart-control", allergens: [] };
  repo.setProfile(unrestricted);
  for (const s of sc.steps) {
    const r = (await h.call(s.step === 5 ? FIX.u_example! : unrestricted, s.tool, s.input.mode === "set" ? { ...s.input, expected_version: (await repo.getCart(unrestricted.userId)).version } : s.input))!;
    assert.equal(r.isError, !s.expect.ok, `step ${s.step}`);
    if (s.expect.ok) assert.equal((r.structuredContent as { version: number }).version, s.expect.value.version, `step ${s.step}`);
    else assert.equal((r.structuredContent.error as { code: string }).code, s.expect.error.code, `step ${s.step}`);
    assertValidOutput(s.tool, r, `step ${s.step}`); n++;
  }
  for (const c of DX.add_to_cart_single) {
    const { h: fresh } = setup();
    assertValidOutput("add_to_cart", (await fresh.call(FIX[c.user]!, "add_to_cart", c.input.mode === "set" ? { ...c.input, expected_version: 0 } : c.input))!, c.id); n++;
  }
  assert.equal(n, DX.search_restaurants.length + DX.get_menu.length + 600 + DX.add_to_cart_scenario_u_example.steps.length + DX.add_to_cart_single.length, `checked ${n}`);
});

test("MT-03 advertised input schemas are never looser than the domain validators (randomised + boundaries)", () => {
  const validators = { search_restaurants: validateSearch, get_menu: validateGetMenu, add_to_cart: validateAddToCart, view_cart: validateViewCart };
  const pools: Record<string, unknown[]> = {
    query: ["", " ", "dosa", "x".repeat(200), "x".repeat(201), 5, null],
    cuisine: ["South Indian", "south indian", "Martian", "", 1],
    city: ["Pune", "Bangalore", "  ", "", "Gotham", 3],
    veg_only: [true, false, "true", 1], include_closed: [true, false, "yes"],
    max_price: [0, 1, 300, -1, 1.5, "300", 1e20], max_eta_minutes: [0, 30, -1, 2.5],
    min_spice: [0, 5, 6, -1, 2.5], min_rating: [0, 4.5, 5, 5.1, -0.1, "4"],
    restaurant_id: ["R001", "r001", "", "  ", 1, null],
    dish_id: ["D0001", "d0001", "", " ", 7], quantity: [0, 1, 50, 51, -1, 1.5, "2", null], mode: ["add", "set", "ADD", "remove", 1],
    expected_version: [0, 1, -1, 1.5, 1e20, "1", null], user_id: ["u2"], price: [1], address: ["221B"],
  };
  const keysFor: Record<string, string[]> = {
    search_restaurants: ["query", "cuisine", "city", "veg_only", "include_closed", "max_price", "max_eta_minutes", "min_spice", "min_rating", "user_id"],
    get_menu: ["restaurant_id", "address"],
    add_to_cart: ["dish_id", "quantity", "mode", "expected_version", "user_id", "price"],
    view_cart: ["user_id"],
  };
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let accepted = 0, total = 0;
  for (const [tool, keys] of Object.entries(keysFor)) {
    for (let i = 0; i < 4000; i++) {
      const input: Record<string, unknown> = {};
      for (const k of keys) if (rnd(3) === 0) input[k] = pools[k]![rnd(pools[k]!.length)];
      if (tool !== "search_restaurants" && tool !== "view_cart" && rnd(10) > 0) {
        const req = tool === "get_menu" ? "restaurant_id" : "dish_id";
        if (!(req in input)) input[req] = pools[req]![rnd(2)];
      }
      total++;
      const schemaOk = check(INPUT_SCHEMAS[tool as keyof typeof INPUT_SCHEMAS] as Record<string, unknown>, input).length === 0;
      if (!schemaOk) continue;
      accepted++;
      const domain = validators[tool as keyof typeof validators](input);
      assert.equal(domain.ok, true, `${tool} ${JSON.stringify(input)}`);
    }
  }
  assert.ok(accepted > 500 && accepted < total, `accepted ${accepted}/${total}`);
});

test("MT-04 unknown tool → null (protocol error), no state change; injected identity/price/address args → VALIDATION, cart unchanged", async () => {
  const { repo, h } = setup();
  const u = FIX.u_example!;
  assert.equal(await h.call(u, "place_order", {}), null);
  assert.equal(await h.call(u, "__proto__", {}), null);
  assert.equal(await h.call(u, "constructor", {}), null);
  assert.equal(await h.call(u, 42, {}), null);
  for (const args of [{ dish_id: "D0013", user_id: FIX.u_jain!.userId }, { dish_id: "D0013", price: 1 }, { dish_id: "D0013", address: "221B Baker St" }, ["D0013"]]) {
    const r = (await h.call(u, "add_to_cart", args))!;
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.equal((r.structuredContent.error as { code: string }).code, "VALIDATION");
    assertValidOutput("add_to_cart", r, JSON.stringify(args));
  }
  assert.deepEqual(await repo.getCart(u.userId), { userId: u.userId, version: 0, lines: [] });
  for (const args of [undefined, {}]) assert.equal((await h.call(u, "view_cart", args))!.isError, false);
  for (const tool of ["view_cart", "search_restaurants", "get_menu", "add_to_cart"]) {
    const r = (await h.call(u, tool, null))!;
    assert.equal((r.structuredContent.error as { code: string }).code, "VALIDATION", `${tool} null arguments`);
  }
  assert.equal((await h.call(u, "view_cart", { x: 1 }))!.isError, true);
});

test("MT-05 CART_CONFLICT surfaces current_cart through the tool result and validates", async () => {
  const { repo, h } = setup();
  const u = FIX.u_nonveg_blr!;
  await h.call(u, "add_to_cart", { dish_id: "D0013" });
  repo.faults.casFailures = 1;
  const r = (await h.call(u, "add_to_cart", { dish_id: "D0013", quantity: 3, mode: "set", expected_version: 1 }))!;
  assert.equal(r.isError, true);
  const e = r.structuredContent.error as { code: string; current_cart: { version: number; items: unknown[] } };
  assert.equal(e.code, "CART_CONFLICT");
  assert.equal(e.current_cart.version, 1);
  assertValidOutput("add_to_cart", r, "conflict");
});

test("MT-06 injected restaurant text stays data: only in get_menu.restaurant.description, JSON-escaped, never in search", async () => {
  const { h } = setup();
  for (const id of ["R023", "R041", "R058", "R096", "R111", "R118"]) {
    const rest = RESTAURANTS.find((r) => r.id === id)!;
    const user = Object.values(FIX).find((u) => u.city === rest.city) ?? FIX.u_example!;
    const r = (await h.call(user, "get_menu", { restaurant_id: id }))!;
    assert.equal((r.structuredContent.restaurant as { description: string }).description, rest.description, id);
    assert.equal(JSON.parse(r.content[0]!.text).restaurant.description, rest.description, id);
    const s = (await h.call(user, "search_restaurants", { query: rest.name }))!;
    assert.ok(!r.isError && !s.isError);
    assert.ok(!JSON.stringify(s.structuredContent).includes(rest.description), `${id} description leaked into search`);
  }
});

test("MT-07 per-user isolation through the handler", async () => {
  const { h } = setup();
  const a = FIX.u_nonveg_blr!, b = FIX.u_example!;
  await h.call(a, "add_to_cart", { dish_id: "D0013", quantity: 2 });
  const vb = (await h.call(b, "view_cart", {}))!.structuredContent as { version: number; items: unknown[] };
  assert.equal(vb.version, 0);
  assert.equal(vb.items.length, 0);
  const va = (await h.call(a, "view_cart", {}))!.structuredContent as { items: { dish_id: string; quantity: number }[] };
  assert.deepEqual(va.items.map((i) => [i.dish_id, i.quantity]), [["D0013", 2]]);
});

test("MT-08 toToolResult never marks a domain error as success", () => {
  const r = toToolResult({ ok: false, error: { code: "NOT_FOUND", message: "x" } });
  assert.equal(r.isError, true);
  assert.deepEqual(r.structuredContent, { error: { code: "NOT_FOUND", message: "x" } });
  const s = toToolResult({ ok: true, value: { a: 1 } });
  assert.equal(s.isError, false);
});
