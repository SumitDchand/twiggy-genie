/**
 * The full eight-tool MCP surface (Claude-owned). This is what app/mcp/route.ts should use once the SDK is
 * installed: gate (./http.ts) → resolve the user from the bearer → tools/list = handler.list(),
 * tools/call = handler.call(user, name, args). null from call ⇒ unknown tool (JSON-RPC protocol error).
 *
 * The S1 tools come from the unchanged tools.ts; the S2 tools from checkoutTools.ts. Order and names are
 * exactly BRIEF_TOOL_NAMES.
 */
import { BRIEF_TOOL_NAMES } from "../domain/types.ts";
import type { UserContext } from "../domain/types.ts";
import type { CommerceService } from "../domain/commerce.ts";
import type { CheckoutService } from "../domain/checkout.ts";
import { createToolHandler, TOOL_DEFS } from "./tools.ts";
import type { ToolDef, ToolResult } from "./tools.ts";
import { CHECKOUT_TOOL_DEFS, createCheckoutToolHandler } from "./checkoutTools.ts";
import type { CheckoutToolDef } from "./checkoutTools.ts";

export type AnyToolDef = ToolDef | CheckoutToolDef;

export const ALL_TOOL_DEFS: readonly AnyToolDef[] = BRIEF_TOOL_NAMES.map((name) => {
  const def = [...TOOL_DEFS, ...CHECKOUT_TOOL_DEFS].find((d) => d.name === name);
  if (!def) throw new Error(`missing tool definition: ${name}`);
  return def;
});

export function createMcpToolHandler(services: { commerce: CommerceService; checkout: CheckoutService }) {
  const s1 = createToolHandler(services.commerce);
  const s2 = createCheckoutToolHandler(services.checkout);
  return {
    list: (): readonly AnyToolDef[] => ALL_TOOL_DEFS,
    async call(user: UserContext, name: unknown, args: unknown): Promise<ToolResult | null> {
      return (await s1.call(user, name, args)) ?? (await s2.call(user, name, args));
    },
  };
}

export type McpToolHandler = ReturnType<typeof createMcpToolHandler>;
