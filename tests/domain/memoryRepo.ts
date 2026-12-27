/**
 * In-memory CommerceRepo test double (Claude-owned). Must pass tests/contracts/commerceRepo.contract.ts.
 * Not a production store: a memory-only demo is partial (CX-01). Test-only extras: setProfile, faults.
 */
import type { CartLine, CartRecord, Dish, Restaurant, UserContext } from "../../src/domain/types.ts";
import type { ChallengeRecord, CheckoutRepo, CheckoutTxRepo, ConfirmationRecord, OrderRecord } from "../../src/domain/checkout-types.ts";

export interface MemorySeed {
  restaurants: Restaurant[]; dishes: Dish[]; users: UserContext[];
  /** R59: as src/db/postgres.ts lockProfile: guests' portions in this host's current group (attached, never stored). */
  guestPortions?: (userId: string) => Promise<Record<string, number>>;
}
export interface MemoryFaults {
  /** Number of upcoming saveCart calls (inside or outside transactions) that report a CAS failure. */
  casFailures?: number;
}
/** Implements the S1 CommerceRepo and the S2 CheckoutRepo draft (a CheckoutRepo is usable as a CommerceRepo). */
export interface MemoryRepo extends CheckoutRepo {
  /** Test helper: replace a stored profile (simulates a committed profile edit). */
  setProfile(profile: UserContext): void;
  /** Test helpers (S2): simulate catalog changes between preview and placement. */
  setRestaurantOpen(id: string, open: boolean): void;
  setDishPrice(id: string, price: number): void;
  /** CX-18: reassign a dish to another restaurant (instantaneous edit; keeps getDishes consistent). */
  setDishRestaurant(id: string, restaurantId: string): void;
  /**
   * CX-14: a catalog UPDATE that respects lockCatalog: it waits while any transaction holds the row's catalog lock,
   * then commits. (setRestaurantOpen / setDishPrice above are instantaneous edits that ignore locks.)
   */
  updateCatalog(change: { restaurantOpen?: [string, boolean]; dishPrices?: [string, number][] }): Promise<void>;
  /** Test inspection (S2): committed rows. */
  counts(): { confirmations: number; challenges: number; orders: number };
  faults: MemoryFaults;
}

const clone = <T>(x: T): T => structuredClone(x);
const sortLines = (ls: readonly CartLine[]): CartLine[] =>
  ls.map((l) => ({ dishId: l.dishId, quantity: l.quantity })).sort((a, b) => (a.dishId < b.dishId ? -1 : a.dishId > b.dishId ? 1 : 0));

class Mutex {
  private tail: Promise<void> = Promise.resolve();
  acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    const prev = this.tail;
    this.tail = prev.then(() => next);
    return prev.then(() => release);
  }
}

export function makeMemoryRepo(seed: MemorySeed, faults: MemoryFaults = {}): MemoryRepo {
  const restaurants = new Map(seed.restaurants.map((r) => [r.id, clone(r)]));
  const dishes = new Map(seed.dishes.map((d) => [d.id, clone(d)]));
  const byRestaurant = new Map<string, Dish[]>();
  for (const d of [...dishes.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const list = byRestaurant.get(d.restaurant_id) ?? [];
    list.push(d);
    byRestaurant.set(d.restaurant_id, list);
  }
  const sortedRestaurants = [...restaurants.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const users = new Map(seed.users.map((u) => [u.userId, clone(u)]));
  const carts = new Map<string, { version: number; lines: CartLine[] }>();
  const cartLocks = new Map<string, Mutex>();
  const profileLocks = new Map<string, Mutex>();
  const lockOf = (m: Map<string, Mutex>, k: string) => { let x = m.get(k); if (!x) { x = new Mutex(); m.set(k, x); } return x; };
  const committed = (u: string): CartRecord => {
    const c = carts.get(u);
    return c ? { userId: u, version: c.version, lines: clone(c.lines) } : { userId: u, version: 0, lines: [] };
  };
  const confirmations = new Map<string, ConfirmationRecord>();
  const challenges = new Map<string, ChallengeRecord>();
  const orders = new Map<string, OrderRecord>();
  const catalogLocks = new Map<string, Mutex>();
  const confLocks = new Map<string, Mutex>(), chLocks = new Map<string, Mutex>(), orderLocks = new Map<string, Mutex>();
  const injectedFailure = () => { if ((faults.casFailures ?? 0) > 0) { faults.casFailures!--; return true; } return false; };

  const reads = {
    async listRestaurants(f: { city?: string; cuisine?: string }) {
      return sortedRestaurants.filter((r) => (f.city === undefined || r.city === f.city) && (f.cuisine === undefined || r.cuisine === f.cuisine)).map(clone);
    },
    async getRestaurant(id: string) { const r = restaurants.get(id); return r ? clone(r) : null; },
    async getDishes(rid: string) { return (byRestaurant.get(rid) ?? []).map(clone); },
    async getDish(id: string) { const d = dishes.get(id); return d ? clone(d) : null; },
  };

  return {
    ...reads,
    faults,
    setProfile(p) { users.set(p.userId, clone(p)); },
    setRestaurantOpen(id, open) { const r = restaurants.get(id); if (r) r.is_open = open; },
    setDishPrice(id, price) { const d = dishes.get(id); if (d) d.price = price; },
    setDishRestaurant(id, rid) {
      const d = dishes.get(id);
      if (!d || d.restaurant_id === rid) return;
      byRestaurant.set(d.restaurant_id, (byRestaurant.get(d.restaurant_id) ?? []).filter((x) => x.id !== id));
      d.restaurant_id = rid;
      byRestaurant.set(rid, [...(byRestaurant.get(rid) ?? []), d].sort((a, b) => (a.id < b.id ? -1 : 1)));
    },
    async updateCatalog(change) {
      // Same order as lockCatalog (restaurant first, then dishes ascending), so the two can never deadlock.
      const keys = [...(change.restaurantOpen ? ["r:" + change.restaurantOpen[0]] : []), ...[...new Set((change.dishPrices ?? []).map(([id]) => id))].sort().map((id) => "d:" + id)];
      const held: (() => void)[] = [];
      try {
        for (const k of keys) held.push(await lockOf(catalogLocks, k).acquire());
        if (change.restaurantOpen) { const r = restaurants.get(change.restaurantOpen[0]); if (r) r.is_open = change.restaurantOpen[1]; }
        for (const [id, price] of change.dishPrices ?? []) { const d = dishes.get(id); if (d) d.price = price; }
      } finally { for (const release of held.reverse()) release(); }
    },
    counts() { return { confirmations: confirmations.size, challenges: challenges.size, orders: orders.size }; },
    async getOrder(id) { const o = orders.get(id); return o ? clone(o) : null; },
    async getCart(u) { return committed(u); },
    async saveCart(u, expected, next) {
      const release = await lockOf(cartLocks, u).acquire();
      try {
        if (injectedFailure()) return false;
        const cur = carts.get(u)?.version ?? 0;
        if (cur !== expected) return false;
        carts.set(u, { version: cur + 1, lines: sortLines(next) });
        return true;
      } finally { release(); }
    },
    async transaction(fn) {
      const staged = new Map<string, { version: number; lines: CartLine[] }>();
      const held: (() => void)[] = [];
      const owned = new Set<string>();
      const take = async (m: Map<string, Mutex>, key: string, tag: string) => {
        if (owned.has(tag + key)) return;
        owned.add(tag + key);
        held.push(await lockOf(m, key).acquire());
      };
      const view = (u: string): CartRecord => {
        const s = staged.get(u);
        return s ? { userId: u, version: s.version, lines: clone(s.lines) } : committed(u);
      };
      const sConf = new Map<string, ConfirmationRecord>(), sCh = new Map<string, ChallengeRecord>(), sOrd = new Map<string, OrderRecord>();
      const cur = <T>(staged: Map<string, T>, base: Map<string, T>, id: string): T | null => {
        const v = staged.get(id) ?? base.get(id);
        return v === undefined ? null : clone(v);
      };
      const insert = <T>(staged: Map<string, T>, base: Map<string, T>, id: string, row: T) => {
        if (staged.has(id) || base.has(id)) throw new Error(`duplicate id ${id}`);
        staged.set(id, clone(row));
      };
      const tx: CheckoutTxRepo = {
        ...reads,
        async getCart(u) { return view(u); },
        async lockProfile(u) {
          await take(profileLocks, u, "p:"); const p = users.get(u);
          return p ? { ...clone(p), ...(seed.guestPortions ? { guestPortions: await seed.guestPortions(u) } : {}) } : null;
        },
        async lockCart(u) { await take(cartLocks, u, "c:"); return view(u); },
        async saveCart(u, expected, next) {
          await take(cartLocks, u, "c:");
          if (injectedFailure()) return false;
          const cur = view(u).version;
          if (cur !== expected) return false;
          staged.set(u, { version: cur + 1, lines: sortLines(next) });
          return true;
        },
        async insertConfirmation(c) { insert(sConf, confirmations, c.id, c); },
        async lockConfirmation(id) { await take(confLocks, id, "f:"); return cur(sConf, confirmations, id); },
        async markConfirmationUsed(id, at) {
          await take(confLocks, id, "f:");
          const c = cur(sConf, confirmations, id);
          if (!c || c.usedAt !== null) return false;
          sConf.set(id, { ...c, usedAt: at });
          return true;
        },
        async insertChallenge(c) { insert(sCh, challenges, c.id, c); },
        async lockChallenge(id) { await take(chLocks, id, "h:"); return cur(sCh, challenges, id); },
        async lockOpenChallenge(confirmationId, now) {
          const ids = new Set([...challenges.keys(), ...sCh.keys()]);
          let best: ChallengeRecord | null = null;
          for (const id of ids) {
            const c = cur(sCh, challenges, id)!;
            if (c.confirmationId !== confirmationId || c.usedAt !== null || c.expiresAt.getTime() <= now.getTime()) continue;
            if (!best || c.createdAt.getTime() > best.createdAt.getTime()) best = c;
          }
          if (!best) return null;
          await take(chLocks, best.id, "h:");
          return cur(sCh, challenges, best.id);
        },
        async markChallengeUsed(id, at) {
          await take(chLocks, id, "h:");
          const c = cur(sCh, challenges, id);
          if (!c || c.usedAt !== null) return false;
          sCh.set(id, { ...c, usedAt: at });
          return true;
        },
        async lockCatalog(rid, dishIds) {
          await take(catalogLocks, "r:" + rid, "k:");
          for (const id of [...new Set(dishIds)].sort()) await take(catalogLocks, "d:" + id, "k:");
        },
        async insertOrder(o) { insert(sOrd, orders, o.id, o); },
        async lockOrder(id) { await take(orderLocks, id, "o:"); return cur(sOrd, orders, id); },
        async markOrderCancelled(id, at) {
          await take(orderLocks, id, "o:");
          const o = cur(sOrd, orders, id);
          if (!o || o.cancelledAt !== null) return false;
          sOrd.set(id, { ...o, cancelledAt: at });
          return true;
        },
      };
      try {
        const out = await fn(tx);
        for (const [u, c] of staged) carts.set(u, c);
        for (const [k, v] of sConf) confirmations.set(k, v);
        for (const [k, v] of sCh) challenges.set(k, v);
        for (const [k, v] of sOrd) orders.set(k, v);
        return out;
      } finally {
        for (const release of held.reverse()) release();
      }
    },
  };
}
