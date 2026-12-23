/**
 * HTTP gate for POST /mcp (Claude-owned, src/mcp/**), run before any JSON-RPC handling.
 * Uses only web-standard Request/Response (Node 24 and Next route handlers).
 *
 * Order [CHOICE, recorded in R5]: 405 method → 413 size → 403 Origin (D6) → 401 bearer.
 * Origin is checked before the token so that a hostile page cannot use the endpoint to test
 * stolen tokens. Each status is tested on its own.
 *
 * D6 (accepted): an absent Origin is allowed with a valid bearer (server-to-server clients). A supplied
 * Origin must equal APP_ORIGIN or an exact MCP_ALLOWED_ORIGINS entry. No wildcards, no trust from
 * Host, and "null" or malformed values are rejected.
 * The token is read only from `Authorization: Bearer`. Query strings and Basic auth are ignored.
 * Token values are never logged or echoed.
 */
import type { AuthResolver, UserContext } from "../domain/types.ts";

export const MAX_MCP_BODY_BYTES = 1_000_000; // [CHOICE] far above any S1 call

export type GateResult = { ok: true; user: UserContext } | { ok: false; response: Response };

/** Canonical "scheme://host[:port]" for an http(s) origin; null if not exactly that. */
export function canonicalOrigin(value: string): string | null {
  let u: URL;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  // WHATWG URL accepts characters like "*" in hosts; allow only DNS labels, IPv4 or bracketed IPv6.
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$|^\[[0-9a-f:.]+\]$/.test(u.hostname)) return null;
  return u.origin === value ? value : null;
}

/**
 * Builds the allow-list from APP_ORIGIN and MCP_ALLOWED_ORIGINS (comma-separated).
 * Fails closed: an entry that isn't an exact origin is a configuration error, so the route refuses to start.
 */
export function parseAllowedOrigins(appOrigin: string | undefined, extra: string | undefined): Set<string> {
  const entries = [appOrigin ?? "", ...(extra ?? "").split(",")].map((s) => s.trim()).filter(Boolean);
  const out = new Set<string>();
  for (const e of entries) {
    const c = canonicalOrigin(e);
    if (c === null) throw new Error(`Invalid origin in MCP origin configuration: ${JSON.stringify(e)}`);
    out.add(c);
  }
  return out;
}

const BEARER = /^Bearer[ ]+([A-Za-z0-9\-._~+/]+=*)$/i;

function deny(status: 401 | 403 | 405 | 413, code: string, message: string, headers: Record<string, string> = {}): GateResult {
  return {
    ok: false,
    response: new Response(JSON.stringify({ error: { code, message } }), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
    }),
  };
}

export async function gateMcpRequest(req: Request, allowedOrigins: ReadonlySet<string>, auth: AuthResolver): Promise<GateResult> {
  if (req.method !== "POST") {
    return deny(405, "METHOD_NOT_ALLOWED", "This endpoint is stateless; use POST", { allow: "POST" });
  }
  const length = req.headers.get("content-length");
  if (length !== null && !(Number(length) <= MAX_MCP_BODY_BYTES)) {
    return deny(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  }
  const origin = req.headers.get("origin");
  if (origin !== null && !allowedOrigins.has(origin)) {
    return deny(403, "ORIGIN_NOT_ALLOWED", "Origin not allowed");
  }
  const header = req.headers.get("authorization");
  const m = header === null ? null : BEARER.exec(header.trim());
  if (!m) {
    return deny(401, "UNAUTHORIZED", "Bearer token required", { "www-authenticate": 'Bearer realm="twiggy-mcp"' });
  }
  const user = await auth.resolveBearer(m[1]!);
  if (!user) {
    return deny(401, "UNAUTHORIZED", "Invalid or expired token",
      { "www-authenticate": 'Bearer realm="twiggy-mcp", error="invalid_token"' });
  }
  return { ok: true, user };
}
