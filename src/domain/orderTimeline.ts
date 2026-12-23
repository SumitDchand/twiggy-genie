/**
 * Order lifecycle simulator (Claude-owned, S2 draft). Pure: the status is derived from the placed
 * snapshot and an injected clock, so nothing background has to run and restarts lose nothing.
 *
 * D7 (accepted, CX-03), times in minutes after placement:
 *   PLACED 0 · ACCEPTED 1 · PREPARING 2 · OUT_FOR_DELIVERY at prep (travel ≥ 1) or ETA − 0.5
 *   (travel 0) · DELIVERED at ETA = prep + travel.
 * F2 (R4.3): this is strictly increasing only when dispatch > 2. The seed's prep minimum is 10, but the
 * seed checker allows prep ≥ 1, so [CHOICE] when dispatch ≤ 2, ACCEPTED and PREPARING move to
 * dispatch/3 and 2·dispatch/3, which keeps five distinct, ordered states.
 * Cancellation is allowed while PLACED or ACCEPTED (R2 §7, CX-02).
 */
import type { OrderRecord, OrderStatus, TimelineEntry } from "./checkout-types.ts";

const MIN = 60_000;

/** Offsets in minutes for each status, strictly increasing whenever eta > 0. */
export function timelineOffsets(prepMinutes: number, travelMinutes: number): Record<OrderStatus, number> {
  const eta = prepMinutes + travelMinutes;
  const dispatch = travelMinutes >= 1 ? prepMinutes : eta - 0.5;
  if (eta <= 0 || dispatch <= 0) return { PLACED: 0, ACCEPTED: 0, PREPARING: 0, OUT_FOR_DELIVERY: 0, DELIVERED: 0 };
  const accepted = dispatch > 2 ? 1 : dispatch / 3;
  const preparing = dispatch > 2 ? 2 : (2 * dispatch) / 3;
  return { PLACED: 0, ACCEPTED: accepted, PREPARING: preparing, OUT_FOR_DELIVERY: dispatch, DELIVERED: eta };
}

const ORDER: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

/** Status reached at `now` (a state is reached at its exact boundary). Clock skew before placement → PLACED. */
export function statusAt(order: Pick<OrderRecord, "placedAt" | "prepMinutes" | "travelMinutes">, now: Date): OrderStatus {
  const off = timelineOffsets(order.prepMinutes, order.travelMinutes);
  const elapsed = (now.getTime() - order.placedAt.getTime()) / MIN;
  let current: OrderStatus = "PLACED";
  for (const s of ORDER) if (elapsed >= off[s]) current = s;
  return current;
}

export function timeline(order: Pick<OrderRecord, "placedAt" | "prepMinutes" | "travelMinutes">, now: Date): TimelineEntry[] {
  const off = timelineOffsets(order.prepMinutes, order.travelMinutes);
  const t0 = order.placedAt.getTime();
  const elapsed = (now.getTime() - t0) / MIN;
  return ORDER.map((status) => ({ status, at: new Date(t0 + off[status] * MIN).toISOString(), reached: elapsed >= off[status] }));
}

export const isCancellableStatus = (s: OrderStatus) => s === "PLACED" || s === "ACCEPTED";
