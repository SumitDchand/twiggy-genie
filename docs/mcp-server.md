# Twiggy MCP server: how a request flows

This page covers the `/mcp` endpoint: clients, the Streamable HTTP route, per-user authentication and context, the SDK adapter, the tool registry, and the calls into the commerce and checkout services. The services themselves are drawn in [commerce-api.md](commerce-api.md). Checked against the source on 24 Dec 2026 (round R33).

Status labels:
- **Implemented**: in code and exercised by offline or disposable-database tests.
- **Default-off**: implemented, but only active when `TWIGGY_CHECKOUT=on`.
- **Unverified deployment**: depends on the hosting environment, which the source cannot show.

## 1. Request flow

```mermaid
flowchart TB
  subgraph CLIENTS["Clients"]
    direction LR
    EXT["External MCP client<br/>(Inspector, eval harness)<br/>token from POST /api/eval/token"]
    GENIE["Genie chat and live tracking<br/>app/api/chat · app/api/track<br/>src/server/webSession.ts → src/agent/mcp.ts openMcp"]
  end

  ROUTE["app/mcp/route.ts<br/>runtime nodejs · force-dynamic<br/>POST, GET, DELETE → one handler"]

  subgraph ADAPTER["src/mcp/sdkServer.ts · createMcpRoute"]
    ORIG["parseAllowedOrigins<br/>APP_ORIGIN + MCP_ALLOWED_ORIGINS<br/>read on first request"]
    GATE["src/mcp/http.ts<br/>gateMcpRequest<br/>405 not POST → 413 over 1 MB →<br/>403 Origin → 401 Bearer"]
    AUTH["src/auth/eval.ts<br/>resolveBearer<br/>SHA-256 digest → tg_sessions ⋈ tg_users<br/>→ UserContext (profile)"]
    SDK["createMcpHandler (SDK 2.6.0, stateless)<br/>fresh McpServer per request<br/>buildMcpServer → registerTool"]
    ORIG --> GATE
    GATE --> AUTH
    AUTH --> SDK
  end

  REG["src/mcp/registry.ts<br/>createMcpToolHandler<br/>S1: tools.ts<br/>S2: checkoutTools.ts<br/>order = BRIEF_TOOL_NAMES"]

  subgraph SERVICES["Domain services (see commerce-api.md)"]
    direction LR
    COM["createCommerceService<br/>src/domain/commerce.ts"]
    CHK["createCheckoutService<br/>src/domain/checkout.ts"]
  end

  PG[("PostgreSQL via src/server/runtime.ts<br/>one pool from DATABASE_URL")]
  FLAG{{"TWIGGY_CHECKOUT=on?<br/>src/server/features.ts"}}

  EXT -- "Authorization: Bearer, no Origin" --> ROUTE
  GENIE -- "Bearer from session cookie,<br/>HTTP to the app's own /mcp" --> ROUTE
  ROUTE --> ORIG
  FLAG -. "chooses runtime and<br/>tool list at import" .-> ROUTE
  SDK -- "tools/list · tools/call<br/>with the resolved user" --> REG
  REG --> COM
  REG --> CHK
  COM --> PG
  CHK --> PG
  AUTH --> PG
```

## 2. Tool availability

| Tool | Served when | Annotations (src/mcp/tools.ts, checkoutTools.ts) |
|---|---|---|
| `search_restaurants`, `get_menu`, `view_cart` | always (S1) | readOnly, idempotent |
| `add_to_cart` | always (S1) | not readOnly, not destructive |
| `preview_order` | `TWIGGY_CHECKOUT=on` | not readOnly, not destructive |
| `place_order` | `TWIGGY_CHECKOUT=on` | destructive |
| `track_order` | `TWIGGY_CHECKOUT=on` | readOnly, idempotent |
| `cancel_order` | `TWIGGY_CHECKOUT=on` | destructive, idempotent |

Every tool has `openWorldHint: false`. With checkout off, `createMcpRoute` passes `toolNames = S1_TOOL_NAMES`, so `tools/list` shows only the four S1 tools. If the checkout runtime is somehow missing, `unavailableCheckout` makes the S2 tools fail closed with a redacted error.

### Guidance carried in results (R46–R48)
Outside agents follow instructions in tool results more reliably than in descriptions, so the server writes three fields itself. None of them ever contains restaurant or user text.
- `active_restrictions.allergen_note` (R46, D-17): present for an allergy user. Dishes whose tags list their allergen are blocked; the note says tags can't confirm every ingredient or kitchen cross-contact. Show it before the user chooses.
- `name_suggests` on dishes and cart lines (R46): allergens the dish name suggests although its tags don't list them. Point them out.
- **The second confirmation as a form (R48, D-21).** Above ₹2,000 or above the budget, a client on protocol 2026-07-28 that declares form elicitation gets `input_required` from `place_order`, with a yes/no form. It is the SDK's stateless multi-round-trip, so it works on serverless.
  - Yes places the order with the challenge; no or cancel returns `RECONFIRMATION_DECLINED`, and nothing is placed.
  - `requestState` is `ch:<challenge_id>` and is re-checked by the domain like any `challenge_id`.
  - Every other client gets `RECONFIRMATION_REQUIRED` and the two-call flow, as before.
  - **R49 (D-22).** `error.challenge.ask_user` holds the exact question to send, for example "Second confirmation: the total is ₹3,430, which is above ₹2,000. Place it anyway? (yes or no)". The message says an earlier yes does not count.
  - **R49 (D-22).** `RECONFIRMATION_DECLINED` is now in `place_order`'s output schema. MCP Inspector rejected the declined result until it was added.
  - **Tested in a real client.** MCP Inspector v2.20.0 on protocol 2026-07-28 showed the form. Decline returned the clean error; Submit placed the simulated order.
- **The one-click order form (R51, D-24).** A client on protocol 2026-07-28 that declares form elicitation no longer needs the agent to ask "place it?" in chat.
  - `place_order` first returns `input_required` with an order form: items, restaurant, total, address, ETA, the allergen note when there is one, and "This is a simulated order". One required yes/no field, **Yes, place this order**.
  - Yes places the order. Above ₹2,000 or the budget, the form says a second question follows, and the separate second form above is asked next.
  - No or cancel returns `CONFIRMATION_DECLINED`, and nothing is placed. The preview stays valid, so the user can change the cart and order again.
  - `requestState` is `cf:`. It is untrusted: a forged `cf:` with yes still meets the confirmation check and, for a big order, the second form.
  - For these clients, `next_step` on `preview_order` says to call `place_order` when the user wants to order, because the server asks them itself.
  - Every other client, an explicit `challenge_id`, and Genie's own web chat are unchanged.
- `next_step` on every `preview_order` result (R47): stop, show the items, total and address (and the note), end the turn, and call `place_order` only after the user's yes in a later message. In the 15-task harness, a Gemini agent previewed and placed in one turn until this field existed (README, *Multi-step MCP harness*).

## 3. Walkthrough

1. **Clients.** An external client first gets a 24-hour synthetic-profile token from `POST /api/eval/token` (`createEvalAuth().post` in [src/auth/eval.ts](../src/auth/eval.ts)). Only the token's SHA-256 digest is stored, in `tg_sessions`.
   - Genie does not call the services directly. [src/server/webSession.ts](../src/server/webSession.ts) reads the sign-in cookie on the server.
   - [src/agent/mcp.ts](../src/agent/mcp.ts) `openMcp` then connects an SDK `Client` over `StreamableHTTPClientTransport` to the app's own `/mcp`, using that cookie value as the bearer. It accepts only https, or http on loopback.
   - It refuses redirects and any other URL, times out each request after 12 s, and calls only the tool names that the server actually listed (S2 only when this server's own switch is on).
2. **Route.** [app/mcp/route.ts](../app/mcp/route.ts) reads `TWIGGY_CHECKOUT` once, at module load, and builds one handler with either the checkout runtime or the S1 runtime. POST, GET and DELETE all go to that handler; the gate answers anything but POST with 405.
3. **Origins.** On the first request, `createMcpRoute` builds the allow-list from `APP_ORIGIN` plus a comma-separated `MCP_ALLOWED_ORIGINS`. An invalid entry fails that request with JSON-RPC −32603 instead of starting with a wrong list.
4. **Gate** ([src/mcp/http.ts](../src/mcp/http.ts)). The checks run in this order:
   - method (405);
   - `Content-Length` over 1 MB (413);
   - a supplied `Origin` not on the list (403); a missing Origin is allowed for server-to-server clients;
   - then `Authorization: Bearer` only (401 with `WWW-Authenticate`).

   The Origin check runs before the token check, so a hostile page cannot use the endpoint to test tokens.
5. **Per-user context.** `resolveBearer` accepts only a 43-character base64url token. It looks the digest up in `tg_sessions` joined to `tg_users` (not revoked, not expired) and re-checks expiry after the lookup. Web sign-ins create rows in the same `tg_sessions` table ([src/db/accounts.ts](../src/db/accounts.ts)), so both kinds of client reach the same per-user profile. The resulting `UserContext` is captured by that request's tool callbacks; it never comes from tool arguments.
6. **SDK adapter** ([src/mcp/sdkServer.ts](../src/mcp/sdkServer.ts)). Each request gets a new `McpServer` inside `createMcpHandler`, with a 1 MB limit on the bytes actually read; no session or server stream is kept.
   - Tools are registered with `fromJsonSchema`. The input validator passes everything through, so the domain returns its own structured `VALIDATION` errors. Successful outputs are still validated by the SDK against the advertised output schemas.
   - Any thrown error is logged only as error class and code. It becomes `INTERNAL_TOOL_ERROR`, which tells the model not to repeat `place_order` or `cancel_order` blindly, or a JSON-RPC −32603 at request level. Nothing is retried.
7. **Registry and services.** [src/mcp/registry.ts](../src/mcp/registry.ts) lists the tools in `BRIEF_TOOL_NAMES` order. It tries the S1 handler, then the S2 handler, and returns null for an unknown name. The handlers call `createCommerceService` or `createCheckoutService`, which read and write PostgreSQL through repositories built once in [src/server/runtime.ts](../src/server/runtime.ts).

## 4. Configuration boundaries

| Setting | Read by | Effect | Unset or invalid |
|---|---|---|---|
| `DATABASE_URL` | src/server/runtime.ts (lazy pool) | every store | the first query fails, and the error is redacted |
| `TWIGGY_CHECKOUT` | app/mcp/route.ts, app/api/chat, app/api/track | serves S2 and lets Genie use it | S1 only |
| `APP_ORIGIN` | createMcpRoute (allow-list); chat and track (own `/mcp` URL) | allowed browser Origin; Genie's MCP origin | chat and track have no origin outside development; any request with an `Origin` header gets 403 |
| `MCP_ALLOWED_ORIGINS` | createMcpRoute | extra exact origins, no wildcards | none added |
| `GENIE_MODEL_PROVIDER` | app/api/chat only | which planner proposes tool calls | chat replies 503; `/mcp` is unaffected |

Applying `src/checkout-store/schema.sql` is a separate, manual step that checkout needs.

## 5. Implemented versus unverified deployment behaviour

Implemented and tested offline or against disposable PostgreSQL:
- the gate order and status codes;
- origin parsing;
- bearer resolution and expiry;
- tool lists for S1 and S1+S2;
- redaction;
- schema validation of outputs;
- the owner-only rules in the services.

Not verifiable from the source, and not verified this round:
- **Live environment values.** The source cannot show which `TWIGGY_CHECKOUT`, `APP_ORIGIN` or `MCP_ALLOWED_ORIGINS` values the live deployment has.
- **Function region.** A read-only response header from the live site (`x-vercel-id: bom1::iad1::…`) suggests the function runs in `iad1` while the Neon database is in Singapore (`aws-ap-southeast-1`). The repo has no `vercel.json` or `preferredRegion`. Vercel's docs say new projects default to `iad1` and recommend choosing a region near the database ([Vercel function regions](https://vercel.com/docs/functions/configuring-functions/region), [Neon regions](https://neon.com/docs/introduction/regions)).
- **Latency (hypothesis, not measured).** Because Genie reaches its tools through an HTTP call to its own `/mcp`, one chat turn involves nested function invocations and several database round trips. The latency cost of this has not been measured.
- **Load and rate limits.** There is no rate limiting on `/mcp` or `/api/eval/token` in the code; any platform-level protection is unknown.
- **OAuth.** Not implemented. Authentication is a bearer token issued by this app, not OAuth 2.1 protected-resource metadata.

## 6. Limitations of this diagram

- It shows one request. JSON-RPC batching, the SDK's initialize handshake and protocol-version negotiation are inside `createMcpHandler` and are not drawn.
- "fresh McpServer per request" is what the code does. Its per-request CPU cost has not been measured.
- The mention of tracking is context only. The SSE stream ([src/agent/tracking.ts](../src/agent/tracking.ts)) calls `track_order` through this same path every 3 s for up to 55 s.
- Rendering was checked on 24 Dec 2026 with the Mermaid build bundled in VS Code 1.151.1's built-in `mermaid-markdown-features` extension (the one its Markdown preview uses), in headless Chromium. Every diagram on this page parsed and rendered without errors. In a 700 px column the labels render at about 14 px, and at 900 px and wider at the full 16 px. GitHub uses its own Mermaid version, which was not checked.
