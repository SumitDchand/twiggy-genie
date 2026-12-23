/**
 * MCP SDK v2 adapter (Claude-owned, src/mcp/**). Uses @modelcontextprotocol/server 2.6.0 as installed.
 * Every request: gate (405/413/403/401, ./http.ts) → user from the bearer → a fresh stateless McpServer
 * whose tools call the registry with that user. No sessions, no state kept between requests.
 *
 * - tools/list advertises exactly our JSON Schemas (fromJsonSchema). Input validation is delegated to the
 *   domain (pass-through validator), so every bad argument gets the same structured VALIDATION error the
 *   offline tests assert, instead of the SDK's generic "Input validation error" text (CX-06).
 * - The SDK still validates our successful outputs against the advertised output schemas.
 * - Body size is enforced on the bytes actually read (maxRequestBodySize), not only on Content-Length.
 * - K4/CX-06: any thrown error (auth, store, SDK) is redacted. Tool failures become a generic INTERNAL
 *   tool error; request-level failures a generic JSON-RPC -32603. Nothing is retried, so an uncertain
 *   write is never replayed; the text tells the model to check state before trying again.
 * app/mcp/route.ts only wires runtime services into createMcpRoute.
 */
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { CallToolResult, JsonSchemaValidator, jsonSchemaValidator } from "@modelcontextprotocol/server";
import type { AuthResolver, Runtime, UserContext } from "../domain/types.ts";
import { S1_TOOL_NAMES } from "../domain/types.ts";
import type { CheckoutRepo } from "../domain/checkout-types.ts";
import { createCommerceService } from "../domain/commerce.ts";
import { createCheckoutService } from "../domain/checkout.ts";
import { gateMcpRequest, MAX_MCP_BODY_BYTES, parseAllowedOrigins } from "./http.ts";
import { createMcpToolHandler } from "./registry.ts";
import type { McpToolHandler } from "./registry.ts";

export const SERVER_INFO = { name: "twiggy-genie", version: "0.1.0" } as const;

/** Advertise the schema; let the domain validate (structured errors, one source of truth). */
const domainValidates: jsonSchemaValidator = {
  getValidator: <T>(): JsonSchemaValidator<T> => (input: unknown) => ({ valid: true as const, data: input as T, errorMessage: undefined }),
};

export const INTERNAL_TOOL_ERROR =
  "INTERNAL: The server could not complete this request. Nothing was retried. " +
  "Check view_cart or track_order before trying again; do not repeat place_order or cancel_order blindly.";

type Log = (msg: string) => void;
const defaultLog: Log = (m) => console.error(m);
/** Logs the error class and code only: never messages, arguments, tokens or connection strings. */
function redacted(e: unknown): string {
  const name = e instanceof Error ? e.name : "Error";
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" || typeof code === "number" ? `${name} code=${code}` : name;
}

export function buildMcpServer(tools: McpToolHandler, user: UserContext, opts: { toolNames?: readonly string[]; log?: Log } = {}): McpServer {
  const server = new McpServer(SERVER_INFO);
  const log = opts.log ?? defaultLog;
  for (const def of tools.list()) {
    if (opts.toolNames && !opts.toolNames.includes(def.name)) continue;
    server.registerTool(def.name, {
      title: def.title,
      description: def.description,
      inputSchema: fromJsonSchema(def.inputSchema as never, domainValidates),
      outputSchema: fromJsonSchema(def.outputSchema as never),
      annotations: def.annotations,
    }, async (args: unknown) => {
      try {
        const r = await tools.call(user, def.name, args);
        if (r) return r as unknown as CallToolResult;
      } catch (e) {
        log(`[mcp] tool ${def.name} failed: ${redacted(e)}`);
      }
      return { isError: true, content: [{ type: "text", text: INTERNAL_TOOL_ERROR }] };
    });
  }
  return server;
}

export interface McpRouteDeps {
  allowedOrigins: ReadonlySet<string>;
  auth: AuthResolver;
  tools: McpToolHandler;
  /** Tools served on this endpoint (default: all eight). */
  toolNames?: readonly string[];
  log?: Log;
}

const internalResponse = () => new Response(
  JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } }),
  { status: 500, headers: { "content-type": "application/json" } },
);

export async function handleMcpRequest(req: Request, deps: McpRouteDeps): Promise<Response> {
  const log = deps.log ?? defaultLog;
  try {
    const gate = await gateMcpRequest(req, deps.allowedOrigins, deps.auth);
    if (!gate.ok) return gate.response;
    const user = gate.user;
    const handler = createMcpHandler(
      () => buildMcpServer(deps.tools, user, { toolNames: deps.toolNames, log }),
      { maxRequestBodySize: MAX_MCP_BODY_BYTES },
    );
    return await handler.fetch(req);
  } catch (e) {
    log(`[mcp] request failed: ${redacted(e)}`);
    return internalResponse();
  }
}

const isCheckoutRepo = (repo: Runtime["repo"]): repo is CheckoutRepo => typeof (repo as Partial<CheckoutRepo>).getOrder === "function";

/** Until the store implements the S2 ports, checkout tools fail closed (redacted tool error); S1 still works. */
function unavailableCheckout(repo: Runtime["repo"]): CheckoutRepo {
  const no = () => { throw new Error("Checkout storage is not available yet"); };
  return { ...repo, transaction: no, getOrder: no } as unknown as CheckoutRepo;
}

export interface McpRouteOptions {
  /** Serve the four S2 checkout tools too. Default false (S1 only) until S2 review clears and storage is ready (CX-06). */
  checkout?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  log?: Log;
}

/**
 * The /mcp handler for a runtime. Origins are read on first request (not at import), so `next build` never
 * needs APP_ORIGIN; an invalid entry fails that request closed with a 500.
 */
export function createMcpRoute(rt: Runtime, opts: McpRouteOptions = {}) {
  const env = opts.env ?? process.env;
  const log = opts.log ?? defaultLog;
  let origins: ReadonlySet<string> | null = null;
  const tools = createMcpToolHandler({
    commerce: createCommerceService(rt.repo),
    checkout: createCheckoutService(isCheckoutRepo(rt.repo) ? rt.repo : unavailableCheckout(rt.repo), rt.clock),
  });
  const toolNames = opts.checkout === true ? undefined : S1_TOOL_NAMES;
  return async (req: Request): Promise<Response> => {
    try {
      origins ??= parseAllowedOrigins(env.APP_ORIGIN, env.MCP_ALLOWED_ORIGINS);
    } catch (e) {
      log(`[mcp] invalid origin configuration: ${redacted(e)}`);
      return internalResponse();
    }
    return handleMcpRequest(req, { allowedOrigins: origins, auth: rt.auth, tools, toolNames, log });
  };
}
