/**
 * JSON Schemas for the four S2 checkout tools (Claude-owned, src/mcp/**). Contract: s2-draft-1
 * (src/domain/checkout-types.ts). New file so the R5 files under Codex review (schemas.ts, tools.ts)
 * stay unchanged. The small builders duplicate schemas.ts on purpose; merge them after review.
 *
 * Same rules as schemas.ts:
 *  - inputSchema guides the client. The domain re-validates every call (strict keys, types, bounds),
 *    so a client that ignores the schema still gets a structured VALIDATION error, never a write.
 *  - Input schemas are never looser than the domain (tested by CT-03): schema-valid ⇒ the domain
 *    accepts the shape. ID patterns are deliberately STRICTER than the domain (ASCII id characters,
 *    ≤ 100 UTF-16 units), so code-point vs code-unit length can never disagree.
 *  - outputSchema = success shape OR {error}, as oneOf over required keys.
 * Wire format checked with real MCP clients: the SDK v2 client and MCP Inspector (CX-03).
 */
import { ALLERGENS, BLOCK_REASON_CODES, DIETS, S1_ERROR_CODES } from "../domain/types.ts";
import { ORDER_STATUSES, S2_ERROR_CODES } from "../domain/checkout-types.ts";
import type { JsonSchema } from "./schemas.ts";

export const CHECKOUT_TOOL_NAMES = ["preview_order", "place_order", "track_order", "cancel_order"] as const;
export type CheckoutToolName = (typeof CHECKOUT_TOOL_NAMES)[number];

/** Same bound the domain uses (checkout.ts MAX_ID_LENGTH). */
export const MAX_ID_LENGTH = 100;

const str = (extra: Record<string, unknown> = {}): JsonSchema => ({ type: "string", ...extra });
const int = (minimum?: number, maximum: number = Number.MAX_SAFE_INTEGER): JsonSchema =>
  ({ type: "integer", ...(minimum !== undefined && { minimum }), maximum });
const bool: JsonSchema = { type: "boolean" };
const nullable = (s: JsonSchema): JsonSchema => ({ anyOf: [s, { type: "null" }] });
const arr = (items: JsonSchema): JsonSchema => ({ type: "array", items });
const en = (values: readonly string[]): JsonSchema => ({ type: "string", enum: [...values] });
const obj = (properties: Record<string, JsonSchema>, optional: readonly string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
  additionalProperties: false,
});
const id = (description: string): JsonSchema => str({ minLength: 1, maxLength: MAX_ID_LENGTH, pattern: "^[A-Za-z0-9_-]+$", description });
const RECONFIRM_REASONS = ["ABOVE_2000", "OVER_BUDGET"] as const;
const ADDRESS_SOURCES = ["profile", "city_centroid"] as const;

/* ---------- output pieces ---------- */

const blockReason = obj({ code: en(BLOCK_REASON_CODES), message: str(), matched: arr(str()) }, ["matched"]);
const activeRestrictions = obj({ diet: en(DIETS), allergens: arr(en(ALLERGENS)), unrecognized_allergens: arr(str()), allergen_tags_acknowledged: { type: "boolean", const: true }, allergen_note: str() }, ["allergen_tags_acknowledged", "allergen_note"]);
const orderItem = obj({ dish_id: str(), name: str(), quantity: int(1, 50), unit_price: int(0), line_total: int(0) });
const deliveryAddress = obj({ label: str(), source: en(ADDRESS_SOURCES) });

export const ORDER_VIEW_SCHEMA = obj({
  order_id: str(),
  status: en([...ORDER_STATUSES, "CANCELLED"]),
  restaurant_id: str(), restaurant_name: str(), items: arr(orderItem), total: int(0),
  delivery_address: deliveryAddress, placed_at: str(), eta_minutes: int(0), estimated_delivery_at: str(),
  timeline: arr(obj({ status: en(ORDER_STATUSES), at: str(), reached: bool })),
  cancellable: bool, cancelled_at: nullable(str()),
});

export const PREVIEW_SCHEMA = obj({
  confirmation_id: str(), expires_at: str(), restaurant_id: str(), restaurant_name: str(), items: arr(orderItem),
  subtotal: int(0), total: int(0), eta_minutes: int(0), delivery_address: deliveryAddress, budget: int(0),
  over_budget: bool, above_2000: bool, max_total: nullable(int(0)), reconfirmation_reasons: arr(en(RECONFIRM_REASONS)),
  active_restrictions: activeRestrictions,
  next_step: str(),
  // R37: only when the restaurant's listed hours end within 60 minutes (India time). Informational, never a block.
  closes_soon: obj({ closes_at: str({ pattern: "^\\d{2}:\\d{2}$" }), minutes_left: int(1, 60) }),
}, ["closes_soon"]);

const checkoutError = obj({
  code: en([...S1_ERROR_CODES, ...S2_ERROR_CODES]),
  message: str(),
  details: obj({
    field: str(), reason: str(), allowed: arr(str()), blocked_reasons: arr(blockReason), unrecognized_allergens: arr(str()),
    changed: arr(en(["cart", "profile", "total"])), max_total: int(0), total: int(0),
  }, ["field", "reason", "allowed", "blocked_reasons", "unrecognized_allergens", "changed", "max_total", "total"]),
  challenge: obj({ challenge_id: str(), reasons: arr(en(RECONFIRM_REASONS)), expires_at: str(), total: int(0), budget: int(0), ask_user: str() }),
}, ["details", "challenge"]);

/** Two separately closed branches: a mixed {error, ...partial success} matches neither (CX-06 #3). */
function withErrorBranch(success: JsonSchema): JsonSchema {
  return { type: "object", oneOf: [success, obj({ error: checkoutError })] };
}

/* ---------- per-tool schemas ---------- */

const orderId = obj({ order_id: id("Order id returned by place_order.") });

export const CHECKOUT_INPUT_SCHEMAS: Readonly<Record<CheckoutToolName, JsonSchema>> = {
  preview_order: obj({
    max_total: { ...int(0), description: "Optional hard spending cap in whole rupees, inclusive. 0 is valid. Never overridable; a larger total returns OVER_STATED_LIMIT." },
  }, ["max_total"]),
  place_order: obj({
    confirmation_id: id("From preview_order. Single use, expires after 10 minutes, bound to the previewed cart, profile and total."),
    challenge_id: id("Only after RECONFIRMATION_REQUIRED, and only once the user has explicitly confirmed again."),
  }, ["challenge_id"]),
  track_order: orderId,
  cancel_order: orderId,
};

export const CHECKOUT_OUTPUT_SCHEMAS: Readonly<Record<CheckoutToolName, JsonSchema>> = {
  preview_order: withErrorBranch(PREVIEW_SCHEMA),
  place_order: withErrorBranch(ORDER_VIEW_SCHEMA),
  track_order: withErrorBranch(ORDER_VIEW_SCHEMA),
  cancel_order: withErrorBranch(ORDER_VIEW_SCHEMA),
};
