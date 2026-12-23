/**
 * Real-Next MCP smoke harness: CLI wrapper (Claude). PREPARED, NOT RUN LIVE. Workflow and cleanup rules:
 * ./smokeRun.ts (tested with deterministic fakes in tests/mcp/smoke.node.test.ts).
 *
 * Without --confirm-live it prints the plan and exits 0: no network, no tokens, no database.
 * With --confirm-live (needs the owner's action-time approval):
 *   - 2 eval tokens (A veg/none/Bengaluru/₹500, B nonveg/peanut/Bengaluru/₹3000) from POST /api/eval/token.
 *     The issuer's TTL is 24 h. Each token's scope is its own new user's cart; the route lists only the 4 S1 tools.
 *   - Tokens stay in memory and are never printed. DATABASE_URL is checked for presence only, never read out.
 *     Base URL must be loopback.
 *   - Cleanup (always; Ctrl-C quiesces the workflow first): empty and verify both carts, then revoke ONLY its own
 *     tokens with runtime.auth.revoke (called on its object), counting each only after it gets 401.
 *     Any unverified step → exit 2.
 *   - Left by design: 2 tg_users rows, empty carts, revoked sessions (no deletes; schema owner is Codex).
 *
 *   export PATH="$PWD/.tools/node-v24.22.1-darwin-arm64/bin:$PATH"
 *   node tests/mcp/smoke/realNext.ts                     # plan only
 *   node tests/mcp/smoke/realNext.ts --confirm-live [--base http://127.0.0.1:3000]
 * Run with the same DATABASE_URL / APP_ORIGIN environment as the dev server; the script loads no env files.
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createSmoke } from "./smokeRun.ts";
import type { SC, SmokeSession } from "./smokeRun.ts";

const args = process.argv.slice(2);
const live = args.includes("--confirm-live");
const baseArg = args.includes("--base") ? args[args.indexOf("--base") + 1] : undefined;
const base = new URL(baseArg ?? "http://127.0.0.1:3000");
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const TIMEOUT_MS = 20_000;
const mcpUrl = new URL("/mcp", base);

const PLAN = [
  "0  gate: unauthenticated initialize → 401; wrong bearer → 401; GET /mcp → 405",
  "1  issue 2 identities: A veg/none/Bengaluru/₹500, B nonveg/peanut/Bengaluru/₹3000 (tokens in memory only, TTL 24 h)",
  "2  tools/list for each = add_to_cart, get_menu, search_restaurants, view_cart (no checkout tools)",
  "3  A: search · get_menu R001 · add D0001 → 1 · add ×2 → 3 · set 1 · D0002 → DIET_CONFLICT",
  "   B: D0010 → ALLERGEN_CONFLICT · view empty · D0002 → UNSUPPORTED_ALLERGEN · A still D0001×1 · both set 0 → empty",
  "4  cleanup (Ctrl-C quiesces first): empty + verify carts; revoke own tokens; count each only once it gets 401; else exit 2",
];

// redirect:"error" keeps every request on the loopback base (CX-09 #3).
const timed = (init?: RequestInit): RequestInit => ({ ...init, redirect: "error", signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS) });
const initBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "smoke", version: "0" } } });

async function main() {
  if (!LOOPBACK.has(base.hostname)) { console.error(`Refusing non-loopback base ${base.origin}`); process.exit(1); }
  console.log(`MCP smoke against ${base.origin} (${live ? "LIVE" : "plan only"})`);
  for (const p of PLAN) console.log(`  ${p}`);
  if (!live) { console.log("No requests sent. Re-run with --confirm-live after approval."); return; }

  if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is not set: revocation would be impossible, so no tokens are created."); process.exit(1); }
  const { runtime } = await import("../../../src/server/runtime.ts");
  const auth = runtime.auth as typeof runtime.auth & { revoke?: (t: string) => Promise<void> };
  if (typeof auth.revoke !== "function") { console.error("runtime.auth.revoke is unavailable: no tokens are created."); process.exit(1); }

  const smoke = createSmoke({
    async postInit(headers) {
      const r = await fetch(mcpUrl, timed({ method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: initBody }));
      await r.body?.cancel();
      return r.status;
    },
    async get() { const r = await fetch(mcpUrl, timed()); await r.body?.cancel(); return r.status; },
    async issue(profile) {
      const r = await fetch(new URL("/api/eval/token", base), timed({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) }));
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    async connect(token): Promise<SmokeSession> {
      const client = new Client({ name: "twiggy-smoke", version: "0.0.0" });
      await client.connect(new StreamableHTTPClientTransport(mcpUrl, {
        fetch: ((u: string | URL, i?: RequestInit) => fetch(u, timed(i))) as never,
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }));
      return {
        listTools: async () => (await client.listTools()).tools.map((t) => t.name),
        call: async (name, a = {}) => { const r = await client.callTool({ name, arguments: a }); return { isError: r.isError === true, sc: (r.structuredContent ?? {}) as SC }; },
        close: () => client.close(),
      };
    },
    revoke: (token) => auth.revoke!(token),
    say: (line) => console.log(line),
  });
  let signals = 0;
  const onSignal = () => { if (++signals === 1) smoke.interrupt(); else console.log("cleanup already running; waiting for it to finish"); };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const result = await smoke.run();
  process.exit(result.exitCode);
}

await main();
