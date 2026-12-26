/**
 * S2 checkout contract DRAFT (Claude-owned). Revision "s2-draft-2" (CX-06: price-bound lines, clock read after locks).
 * Source of truth for decisions: R2 §7 (as accepted by CX-02 with counters A–C), CX-02 timeline counter,
 * D5 lock order and D7 (accepted in CX-03). The reviewed S1 file types.ts is NOT modified. This file adds to it.
 *
 * Gate (same rule as 1b): no shared S2 implementation (Postgres ports, routes) until Codex reviews this file,
 * checkout.ts, orderTimeline.ts and the tests, and both handoffs record matching hashes.
 *
 * [CHOICE]s needing review are marked inline.
 */
import type {
  ActiveRestrictions, AddressSource, BlockReason, BlockReasonCode, CommerceReads, CartWrites,
  DomainError, S1ErrorCode, TxRepo,
} from "./types.ts";

export const S2_CONTRACT_REVISION = "s2-draft-2" as const;

export const CHECKOUT_LIMITS = {
  CONFIRMATION_TTL_MS: 10 * 60_000, // R2 §7: 10 minutes, single use
  CHALLENGE_TTL_MS: 5 * 60_000,     // min(confirmation expiry, issue + 5 min)
  ABOVE_THRESHOLD_RUPEES: 2000,     // brief p.3 M5: strictly greater than ₹2,000
} as const;

export const S2_ERROR_CODES = [
  "CART_EMPTY",
  "OVER_STATED_LIMIT",
  "CONFIRMATION_INVALID",   // unknown OR another user's ID (no existence oracle)
  "CONFIRMATION_USED",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_MISMATCH",  // cart, profile, price or total changed since preview
  "RECONFIRMATION_REQUIRED",
  "RECONFIRMATION_DECLINED", // R48/R49: MCP adapter only, the user said no in the elicitation form; nothing placed
  "CONFIRMATION_DECLINED", // R51: MCP adapter only, the user said no in the one-click order form; nothing placed
  "CHALLENGE_INVALID",
  "NOT_CANCELLABLE",
] as const;
export type S2ErrorCode = (typeof S2_ERROR_CODES)[number];
export type CheckoutErrorCode = S1ErrorCode | S2ErrorCode;

export type ReconfirmReason = "ABOVE_2000" | "OVER_BUDGET";

export interface CheckoutError {
  code: CheckoutErrorCode;
  message: string;
  details?: DomainError["details"] & {
    /** CONFIRMATION_MISMATCH: what changed. */
    changed?: ("cart" | "profile" | "total")[];
    /** OVER_STATED_LIMIT. */
    max_total?: number;
    total?: number;
  };
  /** RECONFIRMATION_REQUIRED only. */
  challenge?: {
    challenge_id: string;
    reasons: ReconfirmReason[];
    expires_at: string;     // ISO-8601
    total: number;
    budget: number;
    /** R49: the exact second-confirmation question for the agent to relay (server-written, no restaurant text). */
    ask_user: string;
  };
}

export type CheckoutResult<T> = { ok: true; value: T } | { ok: false; error: CheckoutError };

/* ---------- stored records (Codex implements in Postgres; Claude in the memory double) ---------- */

export interface OrderItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface DeliverySnapshot {
  label: string;
  lat: number;
  lng: number;
  source: AddressSource;
}

/** One previewed line, bound with its unit price (CX-06 #2: equal-total repricing must not place). */
export interface ConfirmationLine {
  dishId: string;
  quantity: number;
  unitPrice: number;
}

export interface ConfirmationRecord {
  id: string;
  userId: string;
  cartVersion: number;
  profileVersion: number;
  restaurantId: string;
  lines: ConfirmationLine[];  // ascending dishId, as previewed, with unit prices
  total: number;
  maxTotal: number | null;    // hard cap stated by the client, inclusive
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface ChallengeRecord {
  id: string;
  confirmationId: string;
  userId: string;
  reasons: ReconfirmReason[];
  createdAt: Date;
  expiresAt: Date;            // min(confirmation.expiresAt, createdAt + 5 min)
  usedAt: Date | null;
}

/** Immutable snapshot taken at placement (prices, names, address and timing never re-derived). */
export interface OrderRecord {
  id: string;
  userId: string;
  confirmationId: string;
  restaurantId: string;
  restaurantName: string;
  items: OrderItem[];
  total: number;
  delivery: DeliverySnapshot;
  prepMinutes: number;        // max prep among items
  travelMinutes: number;
  etaMinutes: number;         // prep + travel
  placedAt: Date;
  cancelledAt: Date | null;
}

/**
 * S2 ports. Lock order (D5, extended by CX-14): profile → cart → confirmation → challenge → catalog → order.
 * Conditional writes return false instead of throwing, so the domain decides the outcome.
 */
export interface CheckoutTxRepo extends TxRepo {
  insertConfirmation(c: ConfirmationRecord): Promise<void>;
  /** FOR UPDATE. Returns the record regardless of owner; the domain checks ownership. */
  lockConfirmation(id: string): Promise<ConfirmationRecord | null>;
  /** Sets usedAt only if it is still null. */
  markConfirmationUsed(id: string, at: Date): Promise<boolean>;
  insertChallenge(c: ChallengeRecord): Promise<void>;
  lockChallenge(id: string): Promise<ChallengeRecord | null>;
  /** FOR UPDATE on the newest unused challenge of a confirmation with expiresAt > now, if any. */
  lockOpenChallenge(confirmationId: string, now: Date): Promise<ChallengeRecord | null>;
  markChallengeUsed(id: string, at: Date): Promise<boolean>;
  /**
   * CX-14: share-locks the restaurant row, then the dish rows in ascending id order, until the transaction ends
   * (Postgres: SELECT … FOR SHARE). A catalog update that commits before this returns is visible to every later
   * read in the transaction; one that starts after it waits until placement commits or rolls back.
   */
  lockCatalog(restaurantId: string, dishIds: readonly string[]): Promise<void>;
  insertOrder(o: OrderRecord): Promise<void>;
  lockOrder(id: string): Promise<OrderRecord | null>;
  /** Sets cancelledAt only if it is still null. */
  markOrderCancelled(id: string, at: Date): Promise<boolean>;
}

export interface CheckoutRepo extends CommerceReads, CartWrites {
  transaction<T>(fn: (tx: CheckoutTxRepo) => Promise<T>): Promise<T>;
  getOrder(id: string): Promise<OrderRecord | null>;
}

/* ---------- tool I/O ---------- */

/** preview_order. max_total: optional inclusive hard cap in whole rupees; 0 is valid (CX-02). */
export interface PreviewOrderInput { max_total?: number }

export interface PreviewOrderOutput {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  subtotal: number;
  total: number;
  eta_minutes: number;
  delivery_address: { label: string; source: AddressSource };
  budget: number;
  over_budget: boolean;
  above_2000: boolean;
  max_total: number | null;
  /** Placement will return RECONFIRMATION_REQUIRED first, for these reasons. */
  reconfirmation_reasons: ReconfirmReason[];
  active_restrictions: ActiveRestrictions;
  /** R47: what the agent must do next, written by the server (never restaurant text): show this summary and wait for
   *  the user's own yes. The MCP harness found an outside agent that previewed and placed in one turn. */
  next_step: string;
  /** R37: present only when the restaurant's open_hours end within 60 minutes (India time). Informational: is_open
   *  still decides whether orders are taken. */
  closes_soon?: { closes_at: string; minutes_left: number };
}

export interface PlaceOrderInput { confirmation_id: string; challenge_id?: string }

export type OrderStatus = "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED";
export const ORDER_STATUSES: readonly OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

export interface TimelineEntry { status: OrderStatus; at: string; reached: boolean }

export interface OrderView {
  order_id: string;
  status: OrderStatus | "CANCELLED";
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  total: number;
  delivery_address: { label: string; source: AddressSource };
  placed_at: string;
  eta_minutes: number;
  estimated_delivery_at: string;
  /** ETA is modelled from prep + estimated travel; not a live courier position. */
  timeline: TimelineEntry[];
  cancellable: boolean;
  cancelled_at: string | null;
}

export type PlaceOrderOutput = OrderView;
export interface OrderIdInput { order_id: string }

export type { BlockReason, BlockReasonCode };
