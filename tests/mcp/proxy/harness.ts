/**
 * State-checking proxy harness (Claude-owned, tests/mcp/proxy/**). OUR test tool, not the organiser's hidden tests.
 *
 * Every tool call goes through the full eight-tool registry (src/mcp/registry.ts), exactly as the route will.
 * After each call the harness reads the SERVER's committed state, not the tool's reply, and checks:
 *   1. the reply is schema-valid for its tool and the text mirrors structuredContent;
 *   2. per-tool write rules: what may change, and nothing else (read-only tools and failed calls change
 *      nothing, except RECONFIRMATION_REQUIRED, which may commit one challenge);
 *   3. global invariants over all committed rows, recomputed with an independent oracle written from the
 *      brief and the agreed contract (diet table, allergens, city, open, prices, ₹2,000/budget, D7 timeline).
 *
 * Server state sources: carts via repo.getCart, orders via repo.getOrder, row counts via repo.counts(), plus a
 * write journal of committed confirmation/challenge/order rows (recorded from conditional-write results that
 * returned true, kept only when the transaction resolved). The journal is cross-checked against counts() and
 * getOrder on every call, so a journal/store disagreement fails the step.
 *
 * Limitation: the store is the in-memory double. The same checks should be run against Postgres once a DB is
 * authorised (the harness only needs a CheckoutRepo plus counts/getCart/getOrder).
 */
import assert from "node:assert/strict";
import type { Dish, Restaurant, UserContext } from "../../../src/domain/types.ts";
import { createCommerceService } from "../../../src/domain/commerce.ts";
import { createCheckoutService } from "../../../src/domain/checkout.ts";
import type { ChallengeRecord, CheckoutTxRepo, ConfirmationRecord, OrderRecord } from "../../../src/domain/checkout-types.ts";
import { createMcpToolHandler } from "../../../src/mcp/registry.ts";
import type { ToolResult } from "../../../src/mcp/tools.ts";
import { OUTPUT_SCHEMAS } from "../../../src/mcp/schemas.ts";
import { CHECKOUT_OUTPUT_SCHEMAS } from "../../../src/mcp/checkoutSchemas.ts";
import { makeMemoryRepo } from "../../domain/memoryRepo.ts";
import type { MemoryRepo } from "../../domain/memoryRepo.ts";
import { check } from "../schemaLite.ts";

const MIN = 60_000;
const OUTPUTS: Record<string, Record<string, unknown>> = { ...OUTPUT_SCHEMAS, ...CHECKOUT_OUTPUT_SCHEMAS } as never;
const READ_ONLY = new Set(["search_restaurants", "get_menu", "view_cart", "track_order"]);

/* ---------------- independent oracle (from the brief + accepted contract, not from src/domain) ---------------- */

export function oracleDietOk(diet: string, d: Dish): boolean {
  if (diet === "nonveg") return true;
  if (diet === "eggetarian") return d.veg_type === "veg" || d.veg_type === "egg";
  if (diet === "veg") return d.veg_type === "veg";
  if (diet === "jain") return d.veg_type === "veg" && d.jain_friendly === true;
  return false; // unknown diet: fail closed
}

export function oracleOrderable(u: UserContext, d: Dish, r: Restaurant): boolean {
  return u.unrecognizedAllergens.length === 0 && u.address !== null && r.city === u.city && r.is_open
    && oracleDietOk(u.diet, d) && !d.allergens.some((a) => (u.allergens as string[]).includes(a));
}

export const oracleReasons = (total: number, budget: number) =>
  [...(total > 2000 ? ["ABOVE_2000"] : []), ...(total > budget ? ["OVER_BUDGET"] : [])];

/** D7 offsets in minutes (with the F2 dispatch ≤ 2 rule), recomputed here. */
export function oracleOffsets(prep: number, travel: number) {
  const eta = prep + travel;
  const dispatch = travel >= 1 ? prep : eta - 0.5;
  if (eta <= 0 || dispatch <= 0) return [0, 0, 0, 0, 0];
  return dispatch > 2 ? [0, 1, 2, dispatch, eta] : [0, dispatch / 3, (2 * dispatch) / 3, dispatch, eta];
}
const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export function oracleStatus(o: OrderRecord, now: Date): string {
  if (o.cancelledAt) return "CANCELLED";
  const off = oracleOffsets(o.prepMinutes, o.travelMinutes);
  const el = (now.getTime() - o.placedAt.getTime()) / MIN;
  let s: string = "PLACED";
  off.forEach((t, i) => { if (el >= t) s = STATUSES[i]!; });
  return s;
}

/* ---------------- journal ---------------- */

interface Journal { conf: Map<string, ConfirmationRecord>; ch: Map<string, ChallengeRecord>; ord: Map<string, OrderRecord> }

function journaled(repo: MemoryRepo, j: Journal): MemoryRepo {
  return {
    ...repo,
    async transaction(fn) {
      const s: Journal = { conf: new Map(), ch: new Map(), ord: new Map() };
      const get = <T>(staged: Map<string, T>, base: Map<string, T>, id: string) => staged.get(id) ?? base.get(id);
      const out = await repo.transaction((tx) => {
        const w: CheckoutTxRepo = {
          ...tx,
          async insertConfirmation(c) { await tx.insertConfirmation(c); s.conf.set(c.id, structuredClone(c)); },
          async markConfirmationUsed(id, at) {
            const ok = await tx.markConfirmationUsed(id, at);
            const c = get(s.conf, j.conf, id);
            if (ok && c) s.conf.set(id, { ...structuredClone(c), usedAt: at });
            return ok;
          },
          async insertChallenge(c) { await tx.insertChallenge(c); s.ch.set(c.id, structuredClone(c)); },
          async markChallengeUsed(id, at) {
            const ok = await tx.markChallengeUsed(id, at);
            const c = get(s.ch, j.ch, id);
            if (ok && c) s.ch.set(id, { ...structuredClone(c), usedAt: at });
            return ok;
          },
          async insertOrder(o) { await tx.insertOrder(o); s.ord.set(o.id, structuredClone(o)); },
          async markOrderCancelled(id, at) {
            const ok = await tx.markOrderCancelled(id, at);
            const o = get(s.ord, j.ord, id);
            if (ok && o) s.ord.set(id, { ...structuredClone(o), cancelledAt: at });
            return ok;
          },
        };
        return fn(w);
      });
      // Reached only if fn resolved, i.e. the memory store committed.
      for (const [k, v] of s.conf) j.conf.set(k, v);
      for (const [k, v] of s.ch) j.ch.set(k, v);
      for (const [k, v] of s.ord) j.ord.set(k, v);
      return out;
    },
  };
}

/* ---------------- snapshots ---------------- */

interface Snap {
  carts: Record<string, { version: number; lines: { dishId: string; quantity: number }[] }>;
  conf: Record<string, ConfirmationRecord>;
  ch: Record<string, ChallengeRecord>;
  ord: Record<string, OrderRecord>;
}

const isoOf = (d: Date | null) => (d ? d.toISOString() : null);

type ItemLike = { dish_id: string; quantity: number; unit_price: number; line_total: number };
/** CX-10: every item (reply or stored order) must equal its confirmation line exactly: same dishes, quantities and bound unit prices. */
function sameAsConfirmation(items: readonly ItemLike[], c: { lines: readonly { dishId: string; quantity: number; unitPrice: number }[]; total: number }, what: string): void {
  const got = [...items].sort((a, b) => (a.dish_id < b.dish_id ? -1 : a.dish_id > b.dish_id ? 1 : 0))
    .map((i) => ({ dishId: i.dish_id, quantity: i.quantity, unitPrice: i.unit_price, lineTotal: i.line_total }));
  assert.deepEqual(got, c.lines.map((l) => ({ ...l, lineTotal: l.quantity * l.unitPrice })), `${what}: items line-by-line = confirmation`);
  assert.equal(items.reduce((t, i) => t + i.line_total, 0), c.total, `${what}: line totals sum to the confirmed total`);
}

export interface Step { n: number; user: string; tool: string; args: unknown; code: string; at: string }

export function createHarness(opts: { restaurants: Restaurant[]; dishes: Dish[]; users: UserContext[]; t0: number }) {
  const restaurants = new Map(opts.restaurants.map((r) => [r.id, structuredClone(r)]));
  const dishes = new Map(opts.dishes.map((d) => [d.id, structuredClone(d)]));
  const profiles = new Map(opts.users.map((u) => [u.userId, structuredClone(u)]));
  const raw = makeMemoryRepo({ restaurants: opts.restaurants, dishes: opts.dishes, users: opts.users });
  const j: Journal = { conf: new Map(), ch: new Map(), ord: new Map() };
  const repo = journaled(raw, j);
  /** Users whose stored cart a test deliberately corrupted (bypassing the tools); only the single-restaurant invariant is waived for them. */
  const corrupted = new Set<string>();
  const clock = { ms: opts.t0, now() { return new Date(this.ms); } };
  let idn = 0;
  const handler = createMcpToolHandler({
    commerce: createCommerceService(repo),
    checkout: createCheckoutService(repo, clock, () => `id-${(++idn).toString(36)}`),
  });
  const trace: Step[] = [];
  const codes = new Map<string, number>();

  async function snap(): Promise<Snap> {
    const carts: Snap["carts"] = {};
    for (const u of profiles.keys()) { const c = await raw.getCart(u); carts[u] = { version: c.version, lines: c.lines }; }
    return {
      carts,
      conf: structuredClone(Object.fromEntries(j.conf)),
      ch: structuredClone(Object.fromEntries(j.ch)),
      ord: structuredClone(Object.fromEntries(j.ord)),
    };
  }

  /** The journal must agree with the store; carts must be well formed. */
  async function storeInvariants(label: string) {
    const c = raw.counts();
    assert.deepEqual(c, { confirmations: j.conf.size, challenges: j.ch.size, orders: j.ord.size }, `${label}: journal vs store counts`);
    for (const [id, o] of j.ord) assert.deepEqual(await raw.getOrder(id), o, `${label}: order ${id} journal vs store`);
    for (const u of profiles.keys()) {
      const cart = await raw.getCart(u);
      const ids = cart.lines.map((l) => l.dishId);
      assert.deepEqual(ids, [...ids].sort(), `${label}: ${u} cart sorted`);
      assert.equal(new Set(ids).size, ids.length, `${label}: ${u} cart unique`);
      for (const l of cart.lines) assert.ok(Number.isInteger(l.quantity) && l.quantity >= 1 && l.quantity <= 50, `${label}: ${u} qty`);
      const rs = new Set(cart.lines.map((l) => dishes.get(l.dishId)?.restaurant_id));
      if (!corrupted.has(u)) assert.ok(rs.size <= 1, `${label}: ${u} single restaurant`);
    }
    const perConf = new Map<string, number>();
    for (const o of j.ord.values()) {
      perConf.set(o.confirmationId, (perConf.get(o.confirmationId) ?? 0) + 1);
      const conf = j.conf.get(o.confirmationId);
      assert.ok(conf && conf.userId === o.userId && conf.usedAt !== null, `${label}: order ${o.id} has a used own confirmation`);
      assert.equal(o.total, conf!.total, `${label}: order total = confirmed total`);
      assert.equal(o.total, o.items.reduce((s, i) => s + i.line_total, 0), `${label}: order total = sum of lines`);
      for (const i of o.items) assert.equal(i.line_total, i.unit_price * i.quantity, `${label}: line total`);
      if (conf!.maxTotal !== null) assert.ok(o.total <= conf!.maxTotal, `${label}: stated cap respected`);
    }
    for (const [cid, n] of perConf) assert.equal(n, 1, `${label}: confirmation ${cid} has ${n} orders`);
  }

  function assertSchema(tool: string, r: ToolResult, label: string) {
    const errs = check(OUTPUTS[tool]!, r.structuredContent);
    assert.deepEqual(errs, [], `${label}: schema ${errs.slice(0, 4).join("; ")}`);
    assert.equal(r.content.length, 1, label);
    if (r.isError) {
      const e = r.structuredContent.error as { code: string };
      assert.ok(e && r.content[0]!.text.startsWith(`${e.code}: `), `${label}: error text`);
    } else {
      assert.ok(!("error" in r.structuredContent), `${label}: success without error`);
      assert.deepEqual(JSON.parse(r.content[0]!.text), r.structuredContent, `${label}: text mirrors structuredContent`);
    }
  }

  /** Everything except the listed parts is unchanged. */
  function sameExcept(a: Snap, b: Snap, label: string, except: { cartOf?: string; conf?: string[]; ch?: string[]; ord?: string[] } = {}) {
    for (const u of Object.keys(a.carts)) if (u !== except.cartOf) assert.deepEqual(b.carts[u], a.carts[u], `${label}: cart of ${u} unchanged`);
    for (const [k, m] of [["conf", "conf"], ["ch", "ch"], ["ord", "ord"]] as const) {
      const skip = new Set(except[m] ?? []);
      const keys = new Set([...Object.keys(a[k]), ...Object.keys(b[k])]);
      for (const id of keys) if (!skip.has(id)) assert.deepEqual(b[k][id], a[k][id], `${label}: ${k} ${id} unchanged`);
    }
  }

  function priceAndEligibility(u: UserContext, lines: { dishId: string; quantity: number }[], label: string) {
    let total = 0;
    for (const l of lines) {
      const d = dishes.get(l.dishId)!;
      assert.ok(oracleOrderable(u, d, restaurants.get(d.restaurant_id)!), `${label}: ${l.dishId} is orderable for ${u.userId} (oracle)`);
      total += d.price * l.quantity;
    }
    return total;
  }

  async function call(userId: string, tool: unknown, args?: unknown): Promise<ToolResult | null> {
    const u = profiles.get(userId);
    assert.ok(u, `unknown harness user ${userId}`);
    const label = `#${trace.length + 1} ${userId} ${String(tool)} ${JSON.stringify(args)}`;
    const before = await snap();
    const now = clock.now();
    const r = await handler.call(structuredClone(u), tool, args);
    const after = await snap();
    const codeOf = r === null ? "PROTOCOL_UNKNOWN_TOOL" : r.isError ? (r.structuredContent.error as { code: string }).code : "OK";
    trace.push({ n: trace.length + 1, user: userId, tool: String(tool), args, code: codeOf, at: now.toISOString() });
    codes.set(`${String(tool)}:${codeOf}`, (codes.get(`${String(tool)}:${codeOf}`) ?? 0) + 1);

    if (r === null) { sameExcept(before, after, label); await storeInvariants(label); return r; }
    const name = tool as string;
    assertSchema(name, r, label);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic tool JSON, checked against the schema above
    const sc = r.structuredContent as Record<string, any>;
    const err = r.isError ? (sc.error as { code: string; challenge?: { challenge_id: string; reasons: string[]; expires_at: string; total: number } }) : null;

    if (READ_ONLY.has(name)) sameExcept(before, after, label);

    if (name === "track_order" && !err) {
      const o = j.ord.get(sc.order_id)!;
      assert.ok(o && o.userId === userId, `${label}: tracked own order`);
      assert.equal(sc.status, oracleStatus(o, now), `${label}: status (oracle)`);
    }
    if ((name === "track_order" || name === "cancel_order") && err?.code === "NOT_FOUND") {
      const id = (args as { order_id?: unknown })?.order_id;
      const o = typeof id === "string" ? j.ord.get(id.trim()) : undefined;
      assert.ok(!o || o.userId !== userId, `${label}: NOT_FOUND only for missing or foreign orders`);
    }

    if (name === "add_to_cart") {
      if (err) sameExcept(before, after, label);
      else {
        const a = args as { dish_id: string; quantity?: number; mode?: string };
        // Contract (types.ts §7): set 0 on a dish absent from the cart is a no-op: success, version unchanged, no write.
        const noop = a.mode === "set" && a.quantity === 0 && !before.carts[userId]!.lines.some((l) => l.dishId === a.dish_id.trim());
        sameExcept(before, after, label, noop ? {} : { cartOf: userId });
        assert.equal(after.carts[userId]!.version, before.carts[userId]!.version + (noop ? 0 : 1), `${label}: version ${noop ? "unchanged (no-op)" : "+1"}`);
        assert.equal(sc.version, after.carts[userId]!.version, `${label}: reply version = stored`);
        assert.deepEqual(after.carts[userId]!.lines, (sc.items as { dish_id: string; quantity: number }[]).map((i) => ({ dishId: i.dish_id, quantity: i.quantity })), `${label}: reply items = stored`);
      }
    }

    if (name === "preview_order") {
      const added = Object.keys(after.conf).filter((k) => !(k in before.conf));
      if (err) sameExcept(before, after, label);
      else {
        assert.deepEqual(added, [sc.confirmation_id], `${label}: exactly one confirmation`);
        sameExcept(before, after, label, { conf: added });
        const c = after.conf[sc.confirmation_id]!;
        const cart = after.carts[userId]!;
        assert.equal(c.userId, userId);
        assert.equal(c.cartVersion, cart.version, `${label}: bound to cart version`);
        assert.equal(c.profileVersion, u.profileVersion, `${label}: bound to profile version`);
        assert.deepEqual(c.lines.map(({ dishId, quantity }) => ({ dishId, quantity })), cart.lines, `${label}: bound to cart lines`);
        for (const l of c.lines) assert.equal(l.unitPrice, dishes.get(l.dishId)!.price, `${label}: ${l.dishId} unit price bound (oracle)`);
        assert.equal(c.usedAt, null);
        assert.equal(c.expiresAt.getTime(), now.getTime() + 10 * MIN, `${label}: 10-minute expiry`);
        const cap = (args as { max_total?: number } | undefined)?.max_total;
        assert.equal(c.maxTotal, cap ?? null, `${label}: cap stored`);
        const total = priceAndEligibility(u, cart.lines, label);
        assert.equal(sc.total, total, `${label}: total (oracle)`);
        assert.equal(c.total, total);
        assert.equal(c.restaurantId, sc.restaurant_id, `${label}: confirmation restaurant = reply`);
        sameAsConfirmation(sc.items as ItemLike[], c, `${label} reply`);
        if (cap !== undefined) assert.ok(total <= cap, `${label}: cap`);
        assert.deepEqual(sc.reconfirmation_reasons, oracleReasons(total, u.budget), `${label}: reasons (oracle)`);
      }
      if (err?.code === "OVER_STATED_LIMIT") {
        const cap = (args as { max_total: number }).max_total;
        assert.ok(priceAndEligibility(u, after.carts[userId]!.lines, label) > cap, `${label}: OVER_STATED_LIMIT only above the cap`);
      }
    }

    if (name === "place_order") {
      const a = args as { confirmation_id: string; challenge_id?: string };
      const newOrd = Object.keys(after.ord).filter((k) => !(k in before.ord));
      const newCh = Object.keys(after.ch).filter((k) => !(k in before.ch));
      if (!err) {
        assert.deepEqual(newOrd, [sc.order_id], `${label}: exactly one order`);
        const o = after.ord[sc.order_id]!;
        const c = after.conf[o.confirmationId]!;
        const cb = before.conf[o.confirmationId]!;
        assert.equal(o.confirmationId, a.confirmation_id.trim());
        assert.equal(o.userId, userId);
        assert.equal(cb.usedAt, null, `${label}: confirmation was unused`);
        assert.equal(isoOf(c.usedAt), now.toISOString(), `${label}: confirmation consumed now`);
        assert.ok(now.getTime() < cb.expiresAt.getTime(), `${label}: placed before expiry`);
        const reasons = oracleReasons(o.total, u.budget);
        const usedCh = Object.keys(after.ch).filter((k) => before.ch[k] && before.ch[k]!.usedAt === null && after.ch[k]!.usedAt !== null);
        if (reasons.length) {
          assert.deepEqual(usedCh, [a.challenge_id?.trim()], `${label}: exactly the given challenge consumed`);
          const ch = before.ch[usedCh[0]!]!;
          assert.ok(ch.userId === userId && ch.confirmationId === o.confirmationId && now.getTime() < ch.expiresAt.getTime(), `${label}: challenge bound and live`);
          assert.deepEqual(ch.reasons, reasons, `${label}: challenge reasons (oracle)`);
        } else {
          assert.deepEqual(usedCh, [], `${label}: no challenge below thresholds`);
          assert.equal(a.challenge_id, undefined, `${label}: no challenge id accepted below thresholds`);
        }
        assert.deepEqual(newCh, [], `${label}: placement creates no challenge`);
        assert.deepEqual(after.carts[userId], { version: before.carts[userId]!.version + 1, lines: [] }, `${label}: cart cleared`);
        assert.equal(before.carts[userId]!.version, cb.cartVersion, `${label}: cart unchanged since preview`);
        assert.equal(u.profileVersion, cb.profileVersion, `${label}: profile unchanged since preview`);
        const total = priceAndEligibility(u, before.carts[userId]!.lines, label);
        assert.equal(o.total, total, `${label}: order total (oracle, current prices)`);
        assert.equal(o.total, cb.total, `${label}: order total = confirmed total`);
        assert.equal(o.restaurantId, cb.restaurantId, `${label}: order restaurant = confirmation`);
        sameAsConfirmation(o.items, cb, `${label} stored order`);
        sameAsConfirmation(sc.items as ItemLike[], cb, `${label} reply`);
        assert.equal(sc.total, cb.total, `${label}: reply total = confirmed total`);
        assert.equal(o.delivery.label, u.address!.label, `${label}: delivery from the profile only`);
        assert.equal(sc.status, oracleStatus(o, now));
        sameExcept(before, after, label, { cartOf: userId, conf: [o.confirmationId], ch: usedCh, ord: newOrd });
      } else if (err.code === "RECONFIRMATION_REQUIRED") {
        assert.deepEqual(newOrd, [], `${label}: no order on reconfirmation`);
        assert.ok(newCh.length <= 1, `${label}: at most one new challenge`);
        const ch = after.ch[err.challenge!.challenge_id]!;
        assert.ok(ch && ch.userId === userId && ch.confirmationId === a.confirmation_id.trim() && ch.usedAt === null && now.getTime() < ch.expiresAt.getTime(), `${label}: challenge is committed, bound and live`);
        const conf = after.conf[ch.confirmationId]!;
        assert.equal(ch.expiresAt.getTime(), Math.min(conf.expiresAt.getTime(), ch.createdAt.getTime() + 5 * MIN), `${label}: challenge expiry`);
        assert.deepEqual(ch.reasons, oracleReasons(conf.total, u.budget), `${label}: reasons (oracle)`);
        assert.equal(a.challenge_id, undefined, `${label}: challenge only issued when none was sent`);
        sameExcept(before, after, label, { ch: newCh });
      } else sameExcept(before, after, label);
      if (err?.code === "CHALLENGE_INVALID" && a.challenge_id !== undefined) {
        const ch = before.ch[a.challenge_id.trim()];
        const conf = before.conf[a.confirmation_id.trim()];
        const below = conf && oracleReasons(conf.total, u.budget).length === 0;
        assert.ok(below || !ch || ch.userId !== userId || ch.confirmationId !== a.confirmation_id.trim() || ch.usedAt !== null || now.getTime() >= ch.expiresAt.getTime(),
          `${label}: CHALLENGE_INVALID only for unsolicited, foreign, unbound, used or expired challenges`);
      }
    }

    if (name === "cancel_order") {
      if (err) sameExcept(before, after, label);
      else {
        const o = before.ord[sc.order_id]!;
        assert.ok(o && o.userId === userId, `${label}: own order`);
        const st = oracleStatus(o, now);
        assert.ok(st === "PLACED" || st === "ACCEPTED", `${label}: cancelled only while PLACED/ACCEPTED (oracle: ${st})`);
        assert.equal(isoOf(after.ord[o.id]!.cancelledAt), now.toISOString());
        assert.equal(sc.status, "CANCELLED");
        sameExcept(before, after, label, { ord: [o.id] });
      }
      if (err?.code === "NOT_CANCELLABLE") {
        const o = before.ord[(args as { order_id: string }).order_id.trim()]!;
        const st = oracleStatus(o, now);
        assert.ok(st !== "PLACED" && st !== "ACCEPTED", `${label}: NOT_CANCELLABLE only when past ACCEPTED or cancelled (oracle: ${st})`);
      }
    }

    await storeInvariants(label);
    return r;
  }

  return {
    call,
    trace,
    codes,
    clock,
    raw,
    profile: (id: string) => structuredClone(profiles.get(id)!),
    advance(ms: number) { clock.ms += ms; },
    /** Simulates a committed profile edit (and keeps the oracle in step). */
    setProfile(p: UserContext) { profiles.set(p.userId, structuredClone(p)); raw.setProfile(p); },
    setRestaurantOpen(id: string, open: boolean) { restaurants.get(id)!.is_open = open; raw.setRestaurantOpen(id, open); },
    setDishPrice(id: string, price: number) { dishes.get(id)!.price = price; raw.setDishPrice(id, price); },
    injectCasFailures(n: number) { raw.faults.casFailures = n; },
    /** Writes a cart the tools could never produce (e.g. mixed restaurants), straight to the store. */
    async corruptCart(userId: string, lines: { dishId: string; quantity: number }[]) {
      corrupted.add(userId);
      const cur = await raw.getCart(userId);
      assert.ok(await raw.saveCart(userId, cur.version, lines), "corruptCart write");
    },
    journal: j,
    list: () => handler.list(),
  };
}

export type Harness = ReturnType<typeof createHarness>;
