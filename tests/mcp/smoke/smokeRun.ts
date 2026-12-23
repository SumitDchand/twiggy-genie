/**
 * Real-Next MCP smoke workflow, transport-free core (Claude). realNext.ts supplies real fetch/SDK/revoke deps;
 * tests/mcp/smoke.node.test.ts supplies deterministic fakes. PREPARED, NOT RUN LIVE.
 *
 * Interruption is quiesced, never raced:
 *  - every workflow step goes through `guard`. After interrupt() no new step starts, and the step already in
 *    flight runs to completion (its result is still registered: a received token goes on the revoke list, a
 *    finished connect goes on the cart-cleanup list);
 *  - cleanup starts only after the workflow promise has settled. If it does not settle within quiesceMs, cleanup
 *    revokes tokens FIRST (so any straggling request gets 401) and reports carts as unverified: never "clean".
 * Issuance is "unknown" (cleanup incomplete) whenever a response carries no usable token, except a readable 4xx
 * error body, which the issuer returns before creating anything.
 * Tokens are never written to output: every line passes through scrub().
 */
export type SC = Record<string, unknown> & { error?: { code?: string }; items?: { dish_id: string; quantity: number }[] };
export interface SmokeSession {
  listTools(): Promise<string[]>;
  call(name: string, args?: Record<string, unknown>): Promise<{ isError: boolean; sc: SC }>;
  close(): Promise<void>;
}
export interface SmokeDeps {
  /** POST initialize to /mcp with the given extra headers; returns the HTTP status. */
  postInit(headers: Record<string, string>): Promise<number>;
  /** GET /mcp; returns the HTTP status. */
  get(): Promise<number>;
  /** POST /api/eval/token. body is null when unreadable. */
  issue(profile: object): Promise<{ status: number; body: unknown }>;
  connect(token: string): Promise<SmokeSession>;
  revoke(token: string): Promise<void>;
  say(line: string): void;
  /** How long cleanup waits for an interrupted step to settle (default 30 s). */
  quiesceMs?: number;
  /** Exact tools/list the route must expose (default: the four S1 tools; becomes all eight once S2 ships). */
  expectedTools?: readonly string[];
}
export interface SmokeResult { exitCode: 0 | 1 | 2 | 130; failures: number; revoked: number; owned: number; cartsVerified: number; sessions: number; unknownIssuance: number; quiesced: boolean; interrupted: boolean }

export const PROFILES = {
  A: { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
  B: { diet: "nonveg", allergens: ["peanut"], city: "Bengaluru", budget: 3000 },
} as const;
export const S1_TOOLS = ["add_to_cart", "get_menu", "search_restaurants", "view_cart"] as const;

class Stopped extends Error {}
/**
 * "D0001:1,…" for a SUCCESSFUL, well-formed cart (items array + numeric total); null otherwise (CX-09 #1/#2).
 * An empty cart is "" only with items [] and total 0, so a missing payload can never pass as empty.
 */
export function cartOf(r: { isError: boolean; sc: SC }): string | null {
  const items = r.sc.items;
  if (r.isError || !Array.isArray(items) || typeof r.sc.total !== "number") return null;
  if (items.some((i) => typeof i?.dish_id !== "string" || !Number.isInteger(i?.quantity))) return null;
  if (items.length === 0 && r.sc.total !== 0) return null;
  return items.map((i) => `${i.dish_id}:${i.quantity}`).join(",");
}
const show = (r: { isError: boolean; sc: SC }) => (r.isError ? `error ${r.sc.error?.code ?? "?"}` : cartOf(r) ?? "malformed cart");

export function createSmoke(d: SmokeDeps) {
  let stopping = false;
  let stopTimer: Promise<false> | null = null;
  let releaseTimer: (() => void) | null = null;
  /** Set by run(): switches the wait from "workflow done" to "workflow done OR quiesce timer". */
  let wake: (() => void) | undefined;
  const owned: string[] = [];
  const sessions: { key: string; s: SmokeSession }[] = [];
  // Cleanup may undo only this workflow's last acknowledged write. A cart
  // refresh cannot authorize deletion of a newer edit by another session.
  const ownedLine = new Map<SmokeSession, number>();
  let unknownIssuance = 0, failures = 0;
  const scrub = (s: string) => owned.reduce((t, tok) => t.split(tok).join("<redacted>"), s);
  const say = (s: string) => d.say(scrub(s));
  const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; say(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `: ${detail}` : ""}`); };
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => { if (stopping) throw new Stopped(); return fn(); };

  async function issue(key: "A" | "B"): Promise<string | null> {
    let res: { status: number; body: unknown };
    try { res = await d.issue(PROFILES[key]); } catch (e) { unknownIssuance++; check(`issue identity ${key}`, false, `request failed (${(e as Error).name})`); return null; }
    const token = typeof (res.body as { token?: unknown } | null)?.token === "string" && (res.body as { token: string }).token.length > 0 ? (res.body as { token: string }).token : null;
    if (token) owned.push(token); // registered for revocation before the status is judged
    else {
      const readable4xx = res.status >= 400 && res.status < 500 && res.body !== null && typeof res.body === "object";
      if (!readable4xx) unknownIssuance++;
    }
    const ok = res.status === 200 && token !== null;
    check(`issue identity ${key}`, ok, `status ${res.status}${token ? " (token registered for revocation)" : " (no usable token)"}`);
    return ok ? token : null;
  }

  async function steps() {
    const pre = [
      ["unauthenticated initialize → 401", (await guard(() => d.postInit({}))) === 401],
      ["wrong bearer → 401", (await guard(() => d.postInit({ authorization: "Bearer not-a-real-token" }))) === 401],
      ["GET /mcp → 405", (await guard(() => d.get())) === 405],
    ] as const;
    for (const [name, ok] of pre) check(name, ok);
    // CX-09 #3: never create tokens against a server whose gate is not behaving.
    if (pre.some(([, ok]) => !ok)) { say("preflight failed: no identities issued"); return; }
    const by: Record<string, SmokeSession> = {};
    for (const key of ["A", "B"] as const) {
      const token = await guard(() => issue(key));
      if (!token) return;
      // Registered inside the guarded step, so a connect that finishes after interrupt() is still cleaned up.
      by[key] = await guard(async () => { const s = await d.connect(token); sessions.push({ key, s }); return s; });
    }
    const A = by.A!, B = by.B!;
    const want = [...(d.expectedTools ?? S1_TOOLS)].sort().join(",");
    for (const [k, s] of [["A", A], ["B", B]] as const) {
      const names = (await guard(() => s.listTools())).sort().join(",");
      check(`tools/list ${k} = expected tools`, names === want, names);
    }
    const call = (s: SmokeSession, n: string, a?: Record<string, unknown>) => guard(() => s.call(n, a));
    const cart = async (name: string, s: SmokeSession, tool: string, a: Record<string, unknown> | undefined, expected: string) => {
      if (a?.mode === "set" && a.expected_version === undefined) {
        check(name, false, "no verified cart version, skipped edit");
        return;
      }
      const r = await call(s, tool, a);
      const v = r.sc.version;
      const valid = cartOf(r) === expected && typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
      if (r.isError && r.sc.error?.code === "CART_CONFLICT") ownedLine.delete(s);
      if (valid && tool === "add_to_cart") {
        if (expected) ownedLine.set(s, v);
        else ownedLine.delete(s);
      }
      check(name, valid, show(r));
      return valid ? v : undefined;
    };
    const denied = async (name: string, s: SmokeSession, a: Record<string, unknown>, code: string) => {
      const r = await call(s, "add_to_cart", a);
      check(name, r.isError && r.sc.error?.code === code, r.isError ? `error ${r.sc.error?.code}` : "succeeded");
    };
    let r = await call(A, "search_restaurants");
    check("A search {} returns restaurants", !r.isError && Array.isArray(r.sc.restaurants) && (r.sc.restaurants as unknown[]).length > 0, show(r));
    r = await call(A, "get_menu", { restaurant_id: "R001" });
    check("A get_menu R001 returns dishes", !r.isError && Array.isArray(r.sc.dishes) && (r.sc.dishes as unknown[]).length > 0, show(r));
    await cart("A add D0001 → D0001:1", A, "add_to_cart", { dish_id: "D0001" }, "D0001:1");
    const added = await cart("A add D0001 ×2 → D0001:3", A, "add_to_cart", { dish_id: "D0001", quantity: 2 }, "D0001:3");
    const edited = await cart("A set D0001 1 → D0001:1", A, "add_to_cart", { dish_id: "D0001", quantity: 1, mode: "set", expected_version: added }, "D0001:1");
    await denied("A add nonveg D0002 → DIET_CONFLICT", A, { dish_id: "D0002" }, "DIET_CONFLICT");
    await denied("B add peanut D0010 → ALLERGEN_CONFLICT", B, { dish_id: "D0010" }, "ALLERGEN_CONFLICT");
    const empty = await cart("B view empty (isolation)", B, "view_cart", undefined, "");
    await denied("B add untagged D0002 → UNSUPPORTED_ALLERGEN", B, { dish_id: "D0002", quantity: 2 }, "UNSUPPORTED_ALLERGEN");
    await cart("A view unaffected by B", A, "view_cart", undefined, "D0001:1");
    await cart("A remove D0001 → empty", A, "add_to_cart", { dish_id: "D0001", quantity: 0, mode: "set", expected_version: edited }, "");
    await cart("B remove D0002 → empty", B, "add_to_cart", { dish_id: "D0002", quantity: 0, mode: "set", expected_version: empty }, "");
  }

  async function cleanup(quiesced: boolean) {
    let cartsVerified = 0;
    let revoked = 0;
    const revokeAll = async () => {
      for (const [n, tok] of owned.entries()) {
        try {
          await d.revoke(tok);
          const status = await d.postInit({ authorization: `Bearer ${tok}` });
          check(`cleanup: token #${n + 1} revoked (now 401)`, status === 401, `status ${status}`);
          if (status === 401) revoked++;
        } catch (e) { check(`cleanup: token #${n + 1} revoked (now 401)`, false, (e as Error).name); }
      }
    };
    if (!quiesced) {
      say(`cleanup: an interrupted step did not finish within ${d.quiesceMs ?? 30_000} ms; revoking tokens first, carts NOT verified`);
      await revokeAll();
    } else {
      for (const { key, s } of sessions) {
        try {
          const version = ownedLine.get(s);
          if (version !== undefined) await s.call("add_to_cart", { dish_id: "D0001", quantity: 0, mode: "set", expected_version: version });
          const v = await s.call("view_cart");
          const ok = cartOf(v) === "";
          check(`cleanup: cart ${key} verified empty`, ok, show(v));
          if (ok) cartsVerified++;
        } catch (e) { check(`cleanup: cart ${key} verified empty`, false, (e as Error).name); }
        try { await s.close(); } catch { /* best effort */ }
      }
      await revokeAll();
    }
    say(`cleanup: ${revoked}/${owned.length} own tokens confirmed revoked; ${cartsVerified}/${sessions.length} carts verified empty`);
    if (unknownIssuance) say(`cleanup: ${unknownIssuance} issuance attempt(s) gave no usable token; a token may exist that this run never received. It cannot be revoked here and expires 24 h after issue.`);
    return { cartsVerified, revoked };
  }

  return {
    /** Stop starting new steps; run() then quiesces and cleans up. Safe to call more than once. */
    interrupt() {
      if (stopping) return;
      stopping = true;
      say("interrupted: finishing the step in flight, then cleaning up");
      stopTimer = new Promise<false>((res) => { const t = setTimeout(() => res(false), d.quiesceMs ?? 30_000); releaseTimer = () => { clearTimeout(t); res(false); }; });
      wake?.();
    },
    async run(): Promise<SmokeResult> {
      const workflow = steps().then(() => true as const, (e) => {
        if (!(e instanceof Stopped)) { failures++; say(`FAIL  unexpected ${(e as Error).name}: ${scrub(String((e as Error).message)).slice(0, 200)}`); }
        return true as const;
      });
      // Wait for the workflow, unless an interrupt's quiesce timer runs out first.
      const quiesced = await new Promise<boolean>((resolve) => {
        void workflow.then(() => resolve(true));
        wake = () => { void stopTimer!.then(resolve); };
        if (stopping) wake();
      });
      releaseTimer?.();
      const { cartsVerified, revoked } = await cleanup(quiesced);
      const incomplete = revoked < owned.length || cartsVerified < sessions.length || unknownIssuance > 0 || !quiesced;
      if (incomplete) say("Cleanup INCOMPLETE (see above). Unrevoked tokens expire 24 h after issue.");
      const exitCode = incomplete ? 2 : stopping ? 130 : failures ? 1 : 0;
      say(stopping ? "run interrupted" : failures ? `${failures} check(s) failed` : "all checks passed");
      return { exitCode, failures, revoked, owned: owned.length, cartsVerified, sessions: sessions.length, unknownIssuance, quiesced, interrupted: stopping };
    },
  };
}
