# Twiggy Genie: Architecture (offline reviewable draft)

This document describes the code as it stands in this draft. It is **not** a claim of live readiness:
- no model provider is connected;
- checkout is switched off on the public routes;
- nothing has been validated in a deployed environment, with a live model or with a real order.

Menu allergen tags are incomplete. Nothing in this system is a dietary or allergy safety guarantee.

Status labels used below:
- **Implemented**: code is in place and used by a route or harness today.
- **Default-off**: implemented and tested offline, but disabled in the shipped wiring.
- **Staged**: implemented and tested against disposable databases, but not wired to a public route.
- **Simulated**: deliberately not real-world (ETA, delivery progress).

## 1. Diagram

```mermaid
flowchart LR
  subgraph Browser
    A["/account<br/>app/(genie)/account/page.tsx"]
    G["/genie<br/>app/(genie)/genie/page.tsx"]
    A -. "BroadcastChannel 'twiggy-genie-session'<br/>{type:'changed'|'profile'} only" .-> G
  end
  subgraph "Next.js server (Node runtime)"
    AUTH["/api/auth<br/>src/auth/accounts.ts"]
    CHAT["/api/chat<br/>src/agent/chat.ts → genie.ts<br/>model: null (default-off)"]
    EVAL["/api/eval/token<br/>src/auth/eval.ts"]
    MCP["/mcp<br/>src/mcp/http.ts gate → sdkServer.ts<br/>S1 tools only"]
    REG["Tool registry<br/>src/mcp/registry.ts"]
    DOM["Domain<br/>commerce.ts · eligibility.ts · checkout.ts (S2)<br/>eta.ts · orderTimeline.ts (simulated)"]
    PROV["Provider candidate<br/>provider.server.ts · gemini.server.ts<br/>(unwired)"]
  end
  DB[("PostgreSQL 17<br/>src/db/schema.sql (+ accounts.sql,<br/>checkout-store/schema.sql: migration not authorized)")]
  EXT["External MCP client<br/>(eval harness, Claude, Inspector)"]

  A -- "form POST, cookie session" --> AUTH
  G -- "NDJSON stream, cookie session" --> CHAT
  CHAT -- "MCP over HTTP to own /mcp,<br/>server-held bearer" --> MCP
  CHAT -. "not connected" .- PROV
  EXT -- "Bearer token" --> MCP
  EXT -- "profile JSON → token" --> EVAL
  MCP --> REG --> DOM --> DB
  AUTH --> DB
  EVAL --> DB
```

The chat route reaches the catalog and cart **only** through the app's own `/mcp` endpoint (`src/agent/mcp.ts`). It has no private shortcut, so the agent is held to the same tool contract and checks as any external client.

## 2. Components and status

| Piece | Paths | Status |
|---|---|---|
| S1 MCP tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart` | `app/mcp/route.ts`, `src/mcp/{http,sdkServer,registry,tools,schemas}.ts`, `src/domain/commerce.ts` | **Implemented.** Stateless Streamable HTTP. The gate checks method, size, Origin, then bearer, in that order (`http.ts`). A fresh SDK server is built per request. Needs `DATABASE_URL`. |
| S2 checkout tools: `preview_order`, `place_order`, `track_order`, `cancel_order` | `src/domain/checkout.ts`, `src/mcp/checkout{Tools,Schemas}.ts`, `src/checkout-store/{postgres.ts,schema.sql}`, `src/server/runtime.ts` (`checkoutRuntime`) | **Staged / default-off.** `createMcpRoute` serves S1 unless `checkout:true` (`sdkServer.ts:111–129`); the public route uses the default. The checkout tables are not applied to any development database. Covered by memory tests and by `test:checkout-db` / `test:checkout-route-db`, which need a disposable `TEST_DATABASE_URL`. |
| Eligibility and allergy boundary | `src/domain/eligibility.ts`, `commerce.ts`, `checkout.ts` | **Implemented.** Any saved allergy, recognised or not, refuses search results, additions, preview and placement (`UNSUPPORTED_ALLERGEN`). A conservative choice; see §5. |
| Eval token | `app/api/eval/token/route.ts`, `src/auth/eval.ts` | **Implemented.** Creates a fresh synthetic user plus a 24 h bearer from `{diet, allergens, city, budget}`. |
| Web accounts | `app/api/auth/route.ts`, `src/auth/accounts.ts`, `src/db/accounts.{ts,sql}` | **Implemented** (sign-up, log-in, profile edit, log-out; cookie session). `accounts.sql` must be applied by an authorized migration. |
| Genie page | `app/(genie)/genie/{page.tsx,view.ts}`, `app/(genie)/{session,allergyNotice}.ts` | **Implemented, but read-only in practice.** Syncs and shows the server cart. Chat input is disabled because no model is connected. Covers bounded requests, account-switch and profile-save invalidation, and capability-accurate restriction notices. |
| Chat route and controller | `app/api/chat/route.ts`, `src/agent/{chat,genie,safety,selection,preferences,availability,contract}.ts` | **Default-off.** Route has `model:null`, so chat messages get HTTP 503 before any conversation logic; sync still works. The controller is exercised offline with scripted proposals (`tests/agent/*`). |
| Chat checkout | `src/agent/mcp.ts:25` (`checkoutApproved=false`) | **Default-off.** The agent never calls S2 tools, even if a server advertises them. |
| Model provider | `src/agent/{provider,gemini}.server.ts` | **Unwired candidate.** No environment lookup, no startup probe, no call from any route. |
| ETA | `src/domain/eta.ts`, `ETA_MODEL` in `src/domain/types.ts` | **Simulated.** Haversine distance × road factor ÷ fixed speed, plus prep time. Addresses use a labelled **city centroid** (`src/auth/delivery.ts`); there is no geocoding or traffic. |
| Order lifecycle | `src/domain/orderTimeline.ts` | **Simulated.** Status is derived from the placed snapshot and the clock: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Cancellation is allowed while PLACED or ACCEPTED. No background jobs. |
| Test kitchen | `tests/integration/preview/*` (`npm run preview:offline`) | **Test harness.** Loopback only, in-memory, fixed clock and fixture identities. Calls S1 handlers in process through test paths. It is not the public `/mcp` contract. |
| M6 evaluation | `src/eval/{intents,runner,score}.ts` | **Scaffold only.** Runs against a fake transport. The real run of at least 25 intents has **not** been performed or authorised. |

## 3. Data model

### PostgreSQL (`src/db/schema.sql`, applied by `npm run seed`)

| Table | Key | Contents and constraints |
|---|---|---|
| `tg_restaurants` | `id` | `data jsonb` (id must match). 120 rows: 20 in each of six cities. |
| `tg_dishes` | `id` | `restaurant_id` FK; `data jsonb` with `veg_type`, `jain_friendly`, `allergens` (7 possible tags), price, spice, prep, rating. 3,000 rows; 875 have an empty tag list, which does not mean allergen-free. |
| `tg_users` | `id` | `profile jsonb`. CHECKs: `diet ∈ {veg, nonveg, jain, eggetarian}`; `allergens` and `unrecognizedAllergens` are arrays; `profileVersion > 0`; budget range; `address` and `city` present. |
| `tg_sessions` | `digest` (SHA-256 hex) | `user_id` FK, `expires_at`, `revoked_at`. Stores only the token digest. |
| `tg_carts` / `tg_lines` | `user_id` / (`user_id`, `dish_id`) | Cart `version` for optimistic concurrency; quantity 1–50 per line. Writes are conditional on the version (`expected_version`). |

### Pending migrations, not applied

- `src/db/accounts.sql`, `tg_web_accounts`: username (`^[a-z0-9_]{3,32}$`), 16-byte salt, 32-byte verifier.
- `src/checkout-store/schema.sql`:
  - `tg_confirmations`: bound to `cart_version`, `profile_version`, `restaurant_id`, line snapshot, `total`, optional `max_total`, `expires_at`, single-use `used_at`.
  - `tg_challenges`: a one-use reconfirmation for orders above ₹2,000 or over budget.
  - `tg_orders`: an immutable snapshot that includes `prep_minutes + travel_minutes = eta_minutes`. `confirmation_id` is unique, so one confirmation gives at most one order.

### In-process state (not persisted)

- **Chat conversations** (`src/agent/chat.ts`). Kept in a map keyed by the session-bearer digest. Each holds:
  - transcript cursor and history;
  - chat-stated restrictions and holds;
  - taste preferences and pending choices or approvals.

  They are lost on restart and never seen by other sessions or direct MCP clients.
- **Browser view state** (`app/(genie)/genie/view.ts`). The UI mirrors the server cart only. The cart shown always comes from `view_cart`.

## 4. Key flows

**Tool call (any client).**
1. `POST /mcp` passes the HTTP gate: method, then body size, then Origin allow-list, then bearer.
2. The bearer digest resolves to a user.
3. A per-request SDK server handles the call.
4. The registry validates arguments and calls the domain with that user.
5. Errors are structured, and thrown errors are redacted. Nothing is retried.

**Chat turn (offline-tested; route disabled).**
1. The browser posts the message with its cookie.
2. The server derives the session key and opens MCP to its own `/mcp` with the server-held bearer.
3. The controller reads the cart and applies chat limits. It treats the model's output as a **proposal**, validated against the tool allow-list, current choices, cart snapshot and restrictions.
4. Restaurant text from tools is dropped before the model sees it.
5. Events stream back as NDJSON: trace, cart, choices, preview, text, done.
6. The browser drops a late result if the account or profile changed meanwhile (`sessionGuard` in `view.ts`).

**Checkout (staged).**
1. `preview_order` re-reads the locked profile and cart and re-checks eligibility.
2. It issues a confirmation valid for 10 minutes, bound to the cart version, profile version, restaurant and total.
3. `place_order` re-checks everything. Above ₹2,000 or over budget, the first call only creates a challenge.
4. A stated `max_total` is a hard cap.
5. Placement consumes the confirmation, writes one order and clears the cart in one transaction (`checkout.ts` header).
6. The chat controller additionally requires an explicit "yes" after a shown preview.

## 5. Trade-offs

- **Fail-closed allergy boundary instead of availability.** Tags are incomplete, so any saved allergy pauses search results, additions and ordering.
  - Cost: 27 of the 40 organizer sample intents carry an allergen and cannot order.
  - Chat-stated allergies pause only that conversation, and they are not saved.
- **Conversation-long chat holds instead of recovery.** Wording that looks like an unverifiable dietary or health requirement holds ordering until a new conversation.
  - Known false positives: "boneless chicken", "salted lassi", "diet coke", "low price meals".
  - Detection is limited English pattern matching. It can miss requests or hold ordinary ones.
- **Agent through its own MCP endpoint instead of direct domain calls.** One contract and one set of checks for the agent and external clients, at the cost of an extra loopback hop per tool call.
- **Stateless MCP instead of sessions.** It is simpler to reason about and avoids state leaking across users, but every request re-authenticates and rebuilds the server.
- **Model as proposer, controller as decider.** Safety does not depend on model obedience. The cost is a large deterministic controller (`genie.ts`) with a limited vocabulary.
- **Simulated ETA and lifecycle instead of live data.** Results are reproducible and need no background jobs, but they are not real delivery estimates.
- **Separate, default-off gates** for the provider, chat checkout and S2 tools. Each can be reviewed and enabled independently. Today the product is a cart viewer plus an offline-tested controller.
- **JSONB rows with CHECKs instead of fully normalised tables.** Close to the supplied dataset shape. Fewer joins, less schema-level typing.

## 6. Remaining validation (not done)

- A live model provider choice and wiring. No model has been called.
- An authorised migration of `accounts.sql` and `checkout-store/schema.sql`, and enabling S2 on the public `/mcp` route.
- The M6 run of at least 25 real intents and its results.
- A rendered-browser check of the Genie and account pages, including cross-tab notices. Only Node tests and a partial loopback fixture exist.
- A deployed HTTPS environment: origin allow-list, cookie prefix, rate limiting (none shared today), password recovery (none).
- Real geocoding, ETA and traffic. A verified ingredient or cross-contact data source, which would be needed before relaxing the allergy boundary.
- Database-backed suites (`test:db`, `test:checkout-db`, `test:checkout-route-db`) need a disposable local PostgreSQL. Their results are recorded per snapshot in the handoff files, not here.
