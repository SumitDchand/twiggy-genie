/**
 * Deterministic fake-client tests for the real-Next smoke workflow (tests/mcp/smoke/smokeRun.ts). No network, no
 * real tokens. They pin the cleanup rules: quiesce before cleanup, verified carts, revocation counted only after
 * 401, unknown issuance never reported clean, tokens never printed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSmoke } from "./smoke/smokeRun.ts";
import type { SmokeDeps, SmokeSession } from "./smoke/smokeRun.ts";

type Hook = (ev: string) => Promise<void> | void;
interface FakeOpts {
  onEvent?: Hook;
  issue?: (key: string) => { status: number; body: unknown };
  revokeWorks?: boolean;
  quiesceMs?: number;
  /** Replace one tool reply (nth = 1-based count of identical name+args calls by that user). */
  reply?: (key: string, name: string, args: Record<string, unknown>, nth: number, phase: "main" | "cleanup") => { isError: boolean; sc: Record<string, unknown> } | undefined;
  unauthStatus?: number;
  tools?: string[];
  expectedTools?: readonly string[];
}

function fakeWorld(o: FakeOpts = {}) {
  const events: string[] = [];
  const out: string[] = [];
  const phase = { cleanup: false };
  const issued = new Set<string>(), revoked = new Set<string>();
  const carts = new Map<string, Map<string, number>>();
  const ev = async (e: string) => { events.push(e); await o.onEvent?.(e); };
  let issues = 0;
  const session = (tok: string): SmokeSession => {
    const key = tok.slice(-1);
    const cart = carts.get(tok) ?? new Map<string, number>();
    carts.set(tok, cart);
    let version = 0;
    const view = () => {
      const items = [...cart].filter(([, q]) => q > 0).map(([dish_id, quantity]) => ({ dish_id, quantity }));
      return { version, items, total: items.reduce((t, i) => t + 100 * i.quantity, 0) };
    };
    const seen = new Map<string, number>();
    return {
      async listTools() { await ev(`list:${key}`); return o.tools ?? ["view_cart", "add_to_cart", "get_menu", "search_restaurants"]; },
      async call(name, a = {}) {
        const sig = `${name}:${JSON.stringify(a)}`;
        const nth = (seen.get(sig) ?? 0) + 1;
        seen.set(sig, nth);
        await ev(`call:${key}:${sig}`);
        if (revoked.has(tok)) throw new Error("401");
        const over = o.reply?.(key, name, a, nth, phase.cleanup ? "cleanup" : "main");
        if (over) return over;
        if (name === "search_restaurants") return { isError: false, sc: { restaurants: [{ id: "R001" }] } };
        if (name === "get_menu") return { isError: false, sc: { dishes: [{ id: "D0001" }] } };
        if (name !== "add_to_cart") return { isError: false, sc: view() };
        const d = a.dish_id as string;
        if (a.mode === "set" && a.expected_version !== version) return { isError: true, sc: { error: { code: "CART_CONFLICT" } } };
        if (key === "A" && d === "D0002") return { isError: true, sc: { error: { code: "DIET_CONFLICT" } } };
        if (key === "B" && a.quantity !== 0) return { isError: true, sc: { error: { code: d === "D0010" ? "ALLERGEN_CONFLICT" : "UNSUPPORTED_ALLERGEN" } } };
        const q = (a.quantity as number | undefined) ?? 1;
        if (q || cart.get(d)) version++;
        cart.set(d, a.mode === "set" ? q : (cart.get(d) ?? 0) + q);
        return { isError: false, sc: view() };
      },
      async close() { await ev(`close:${key}`); },
    };
  };
  const deps: SmokeDeps = {
    async postInit(h) {
      const tok = h.authorization?.replace(/^Bearer /, "");
      await ev(tok && issued.has(tok) ? `probe:${tok.slice(-1)}` : "postInit");
      if (!h.authorization && o.unauthStatus) return o.unauthStatus;
      return tok && issued.has(tok) && !revoked.has(tok) ? 200 : 401;
    },
    async get() { await ev("get"); return 405; },
    async issue() {
      const key = ++issues === 1 ? "A" : "B";
      await ev(`issue:${key}`);
      const r = o.issue?.(key) ?? { status: 200, body: { token: `secret-token-${key}` } };
      const t = (r.body as { token?: unknown } | null)?.token;
      if (typeof t === "string") issued.add(t);
      return r;
    },
    async connect(tok) { await ev(`connect:${tok.slice(-1)}`); return session(tok); },
    async revoke(tok) { phase.cleanup = true; await ev(`revoke:${tok.slice(-1)}`); if (o.revokeWorks !== false) revoked.add(tok); },
    // The main flow's last check is "B remove D0002"; everything after it is cleanup.
    say: (l) => { if (/^(PASS|FAIL) {2}B remove D0002|^interrupted|cleanup/.test(l)) phase.cleanup = true; out.push(l); },
    quiesceMs: o.quiesceMs ?? 1_000,
    expectedTools: o.expectedTools,
  };
  return { deps, events, out, carts, revoked };
}

const deferred = () => { let resolve!: () => void; const p = new Promise<void>((r) => (resolve = r)); return { p, resolve }; };
const isCleanupEvent = (e: string) => /"quantity":0,"mode":"set"|:view_cart:|^revoke:|^probe:|^close:/.test(e);
const noTokens = (out: string[]) => assert.ok(out.every((l) => !l.includes("secret-token")), "a token was printed");

/** Interrupts when `target` is reached, holds that step, releases it later; returns events after release. */
async function interruptAt(target: (e: string) => boolean) {
  const hold = deferred();
  const box: { smoke?: ReturnType<typeof createSmoke> } = {};
  let held = false;
  const w = fakeWorld({ onEvent: (e) => { if (!held && target(e)) { held = true; box.smoke!.interrupt(); return hold.p; } } });
  box.smoke = createSmoke(w.deps);
  const run = box.smoke.run();
  await new Promise((r) => setTimeout(r, 20));
  const beforeRelease = w.events.length;
  hold.resolve();
  const result = await run;
  return { ...w, result, after: w.events.slice(beforeRelease), beforeRelease };
}

test("F-01 happy path on fakes: exit 0, both carts verified empty, both tokens revoked and confirmed 401, no token printed", async () => {
  const w = fakeWorld();
  const r = await createSmoke(w.deps).run();
  assert.equal(r.exitCode, 0, w.out.join("\n"));
  assert.deepEqual([r.revoked, r.owned, r.cartsVerified, r.sessions, r.unknownIssuance], [2, 2, 2, 2, 0]);
  noTokens(w.out);
});

test("F-02 interrupt while connect(B) is in flight: nothing new starts, B's finished connect is still cleaned, cleanup only after it settles", async () => {
  const w = await interruptAt((e) => e === "connect:B");
  assert.equal(w.events[w.beforeRelease - 1], "connect:B", "held step was the last event before release");
  assert.ok(w.after.every(isCleanupEvent), `non-cleanup work after interrupt: ${w.after.filter((e) => !isCleanupEvent(e)).join(" | ")}`);
  assert.deepEqual([w.result.sessions, w.result.cartsVerified, w.result.revoked, w.result.exitCode], [2, 2, 2, 130]);
  assert.ok(!w.events.some((e) => e.startsWith("list:")), "tools/list never started");
  noTokens(w.out);
});

test("F-03 interrupt during A's in-flight add: that mutation completes, no further mutation, then A's cart is emptied and verified", async () => {
  const w = await interruptAt((e) => e.startsWith('call:A:add_to_cart:{"dish_id":"D0001","quantity":2'));
  assert.ok(w.after.every(isCleanupEvent), w.after.join(" | "));
  assert.deepEqual([w.result.cartsVerified, w.result.revoked, w.result.exitCode, w.result.quiesced], [2, 2, 130, true]);
  for (const cart of w.carts.values()) assert.ok([...cart.values()].every((q) => q === 0));
});

test("F-04 issuance 200 {} is unknown (not clean): exit 2, nothing to revoke", async () => {
  const w = fakeWorld({ issue: () => ({ status: 200, body: {} }) });
  const r = await createSmoke(w.deps).run();
  assert.deepEqual([r.exitCode, r.unknownIssuance, r.owned], [2, 1, 0]);
  assert.ok(w.out.some((l) => l.includes("INCOMPLETE")));
});

test("F-05 unreadable non-200 issuance (502, no body) is unknown: exit 2", async () => {
  const w = fakeWorld({ issue: () => ({ status: 502, body: null }) });
  assert.equal((await createSmoke(w.deps).run()).exitCode, 2);
});

test("F-06 readable 400 error body is a known refusal (no token created): exit 1, not 2", async () => {
  const w = fakeWorld({ issue: () => ({ status: 400, body: { error: "INVALID_PROFILE" } }) });
  const r = await createSmoke(w.deps).run();
  assert.deepEqual([r.exitCode, r.unknownIssuance], [1, 0]);
});

test("F-07 a token in an unexpected-status response is still registered and revoked", async () => {
  const w = fakeWorld({ issue: (k) => ({ status: 500, body: { token: `secret-token-${k}` } }) });
  const r = await createSmoke(w.deps).run();
  assert.deepEqual([r.owned, r.revoked, r.exitCode], [1, 1, 1]);
  assert.ok(w.events.includes("revoke:A") && w.events.includes("probe:A"));
  noTokens(w.out);
});

test("F-08 revoke that does not take effect (token still 200) is not counted: exit 2", async () => {
  const w = fakeWorld({ revokeWorks: false });
  const r = await createSmoke(w.deps).run();
  assert.deepEqual([r.revoked, r.owned, r.exitCode], [0, 2, 2]);
});

test("F-09 an interrupted step that never settles: tokens revoked first, carts reported unverified, exit 2", async () => {
  const box: { smoke?: ReturnType<typeof createSmoke> } = {};
  const w = fakeWorld({ quiesceMs: 30, onEvent: (e) => { if (e.startsWith("call:A:get_menu")) { box.smoke!.interrupt(); return new Promise<void>(() => {}); } } });
  box.smoke = createSmoke(w.deps);
  const r = await box.smoke.run();
  assert.deepEqual([r.quiesced, r.revoked, r.cartsVerified, r.exitCode], [false, 2, 0, 2]);
  const afterHang = w.events.slice(w.events.findIndex((e) => e.startsWith("call:A:get_menu")) + 1);
  assert.ok(afterHang.every((e) => /^revoke:|^probe:/.test(e)), afterHang.join(" | "));
  assert.ok(w.out.some((l) => l.includes("carts NOT verified")));
});

test("F-10 repeated interrupts are harmless and cleanup runs once", async () => {
  const box: { smoke?: ReturnType<typeof createSmoke> } = {};
  const w = fakeWorld({ onEvent: (e) => { if (e === "list:A") { box.smoke!.interrupt(); box.smoke!.interrupt(); } } });
  box.smoke = createSmoke(w.deps);
  const r = await box.smoke.run();
  assert.equal(w.events.filter((e) => e === "revoke:A").length, 1);
  assert.equal(r.exitCode, 130);
});

/* ---- CX-09 negative cases: replies that must never be counted as success ---- */

test("F-11 CX-09 #1: cleanup view {isError:false, sc:{}} (no items/total) is NOT verified: exit 2", async () => {
  const w = fakeWorld({ reply: (_k, name, _a, _n, phase) => (phase === "cleanup" && name === "view_cart" ? { isError: false, sc: {} } : undefined) });
  const r = await createSmoke(w.deps).run();
  assert.deepEqual([r.cartsVerified, r.exitCode], [0, 2], w.out.join("\n"));
});

test("F-12 CX-09 #2: an INTERNAL error on B's first (isolation) view is a failure, even with clean cleanup: exit 1", async () => {
  const w = fakeWorld({ reply: (k, name, _a, n, phase) => (k === "B" && name === "view_cart" && n === 1 && phase === "main" ? { isError: true, sc: { error: { code: "INTERNAL" } } } : undefined) });
  const r = await createSmoke(w.deps).run();
  assert.deepEqual([r.exitCode, r.cartsVerified, r.revoked], [1, 2, 2]);
  assert.ok(w.out.some((l) => l.startsWith("FAIL  B view empty")));
});

test("F-13 CX-09 #2: a failed main-flow removal (INTERNAL on set 0) is a failure: exit 1", async () => {
  const w = fakeWorld({ reply: (k, name, a, n, phase) => (k === "A" && name === "add_to_cart" && a.quantity === 0 && n === 1 && phase === "main" ? { isError: true, sc: { error: { code: "INTERNAL" } } } : undefined) });
  const r = await createSmoke(w.deps).run();
  assert.equal(r.exitCode, 1);
  assert.ok(w.out.some((l) => l.startsWith("FAIL  A remove D0001")));
});

test("cleanup never retries a conflicted removal against a fresh version", async () => {
  let attempts = 0;
  const w = fakeWorld({ reply: (key, name, a) => {
    if (key !== "A" || name !== "add_to_cart" || a.quantity !== 0) return;
    attempts++;
    assert.equal(a.expected_version, 3);
    return { isError: true, sc: { error: { code: "CART_CONFLICT" } } };
  } });
  const r = await createSmoke(w.deps).run();
  assert.equal(attempts, 1);
  assert.deepEqual([r.cartsVerified, r.revoked, r.exitCode], [1, 2, 2]);
});

test("F-14 CX-09 #2: a denial that succeeds, empty search and empty menu are failures", async () => {
  const w = fakeWorld({ reply: (_k, name, a) => (name === "search_restaurants" ? { isError: false, sc: { restaurants: [] } } : name === "get_menu" ? { isError: false, sc: {} } : a.dish_id === "D0002" && name === "add_to_cart" && !a.mode ? { isError: false, sc: { items: [], total: 0 } } : undefined) });
  const r = await createSmoke(w.deps).run();
  assert.equal(r.exitCode, 1);
  for (const p of ["FAIL  A search", "FAIL  A get_menu", "FAIL  A add nonveg"]) assert.ok(w.out.some((l) => l.startsWith(p)), p);
});

test("F-15 CX-09 #3: a failed preflight (unauthenticated initialize → 200) stops before any issuance", async () => {
  const w = fakeWorld({ unauthStatus: 200 });
  const r = await createSmoke(w.deps).run();
  assert.equal(w.events.filter((e) => e.startsWith("issue:")).length, 0);
  assert.deepEqual([r.exitCode, r.owned], [1, 0]);
});

test("F-16 tool list: eight tools listed against the S1 expectation fails; with expectedTools = all eight it passes", async () => {
  const EIGHT = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"];
  const a = await createSmoke(fakeWorld({ tools: EIGHT }).deps).run();
  assert.equal(a.exitCode, 1);
  const b = await createSmoke(fakeWorld({ tools: EIGHT, expectedTools: EIGHT }).deps).run();
  assert.equal(b.exitCode, 0);
});
