# Twiggy Genie: Architecture

This document describes the code on `main` as it stands (R67, 27 Dec 2026 IST). The latest changes, R63–R67 (quieter cart steppers, a shorter greeting, an Orders redesign with Reorder, plainer allergen-option wording and a phone-width Profile fix; D-41 to D-44), were verified locally and deployed on 27 Dec, but not yet checked by hand on the live site. For what is live, and how each part was verified, see the [README](README.md#verification) and the [feature table](docs/reference.md#feature-status-moved-from-the-readme).
- **Deployment.** Vercel builds production from `main` (Node runtime, Fluid compute), with functions pinned to sin1 next to the Neon database in ap-southeast-1 (`vercel.json`, R60). Neon PostgreSQL holds all six schemas. Every order is simulated: nothing is cooked, delivered or charged.
- **Planner.** Chosen by environment (`GENIE_MODEL_PROVIDER`): empty = chat off, `local` = deterministic rule planner, `gemini` or `groq` = hosted model, with the rule planner as fallback. R47 (D-18): with `GENIE_FAILOVER_PROVIDER=gemini`, a busy Groq hands the message to Gemini and rests 60 s, and the rule planner answers if both fail. The live site uses Groq.
- **Checkout.** Switched by environment (`TWIGGY_CHECKOUT=on`; default off).
- **Detail docs:**
  - [conversational architecture](docs/conversational-architecture.md): the three-layer chat;
  - [design decisions](docs/design-decisions.md): why each feature was built, with trade-offs;
  - [MCP server](docs/mcp-server.md);
  - [brief compliance](docs/brief-compliance.md).

Menu allergen tags are incomplete. Nothing in this system is a dietary or allergy safety guarantee.

Status labels used below:
- **Implemented**: code is in place and used by a route or harness today.
- **Default-off**: implemented and tested, but enabled only by an environment switch.
- **Staged**: implemented and tested against disposable databases, but not wired to a public route.
- **Simulated**: deliberately not real-world (ETA, delivery progress).

## 1. Diagram

```mermaid
flowchart LR
  subgraph Browser["Browser · one nav bar on every page: Genie · Orders · Group · Profile (R59)"]
    A["/account (Profile)<br/>app/(genie)/account/page.tsx"]
    G["/genie: chat, cart, Review order<br/>app/(genie)/genie/page.tsx · ReviewOrder.tsx"]
    O["/orders<br/>app/(genie)/orders/page.tsx"]
    GR["/group<br/>app/(genie)/group/page.tsx"]
    A -- "sign-up / log-in → open Genie (R40)" --> G
    A -. "BroadcastChannel 'twiggy-genie-session'<br/>{type:'changed'|'profile'} only" .-> G
  end
  subgraph "Next.js 16 server (Node runtime, Vercel)"
    AUTH["/api/auth<br/>src/auth/accounts.ts"]
    CHAT["/api/chat<br/>src/agent/chat.ts → genie.ts (controller)"]
    TRACK["/api/track (SSE)<br/>app/api/track/route.ts"]
    EVAL["/api/eval/token<br/>src/auth/eval.ts"]
    ORD["/api/orders<br/>src/server/ordersRoute.ts"]
    GRP["/api/group · /api/group/stream (SSE, R60)<br/>src/server/{groupRoute,groupStream}.ts"]
    MCP["/mcp<br/>src/mcp/http.ts gate → sdkServer.ts<br/>S1 · S2 when TWIGGY_CHECKOUT=on"]
    REG["Tool registry<br/>src/mcp/registry.ts"]
    DOM["Domain<br/>commerce.ts · eligibility.ts · checkout.ts<br/>hours.ts · eta.ts · orderTimeline.ts (simulated)"]
    PROV["Layer 1 planner (proposes only)<br/>openai.server.ts (Groq) · gemini.server.ts<br/>failover.ts: Groq → Gemini (R47)<br/>fallback: planner.ts (rules)"]
    WRITE["Layer 3 writer (optional)<br/>openai.server.ts, fact-checked by code"]
  end
  DB[("PostgreSQL 17 (Neon, ap-southeast-1)<br/>schema · accounts · checkout-store ·<br/>chat · preferences · groups")]
  EXT["External MCP client<br/>(eval harness, Claude, Inspector)"]

  A -- "form POST, cookie session" --> AUTH
  G -- "NDJSON stream, cookie session" --> CHAT
  G -- "EventSource, cookie session" --> TRACK
  O -- "order list; live status via /api/track" --> ORD
  G -- "group view + pushed changes" --> GRP
  GR -- "join, add, remove, view" --> GRP
  ORD --> DB
  GRP -- "host cart via commerce.addToCart;<br/>one-query change stamp" --> DB
  CHAT -- "MCP over HTTP to own /mcp,<br/>server-held bearer" --> MCP
  CHAT -- "context-minimised input →<br/>one proposed action" --> PROV
  CHAT -- "verified facts → wording" --> WRITE
  TRACK -- "track_order as the signed-in user" --> REG
  EXT -- "Bearer token" --> MCP
  EXT -- "profile JSON → token" --> EVAL
  MCP --> REG --> DOM --> DB
  AUTH --> DB
  CHAT -- "chat state, preferences" --> DB
  EVAL --> DB
```

The chat route reaches the catalog and cart **only** through the app's own `/mcp` endpoint (`src/agent/mcp.ts`). It has no private shortcut, so the agent is held to the same tool contract and checks as any external client.

## 2. Components and status

| Piece | Paths | Status |
|---|---|---|
| S1 MCP tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart` | `app/mcp/route.ts`, `src/mcp/{http,sdkServer,registry,tools,schemas}.ts`, `src/domain/commerce.ts` | **Implemented.** Stateless Streamable HTTP. The gate checks method, size, Origin, then bearer, in that order (`http.ts`). A fresh SDK server is built per request. Needs `DATABASE_URL`. |
| S2 checkout tools: `preview_order`, `place_order`, `track_order`, `cancel_order` | `src/domain/{checkout,hours}.ts`, `src/mcp/checkout{Tools,Schemas}.ts`, `src/checkout-store/{postgres.ts,schema.sql}`, `src/server/runtime.ts` (`checkoutRuntime`) | **Default-off.** `app/mcp/route.ts` serves `createMcpRoute(checkoutRuntime, {checkout:true})` when `checkoutEnabled(process.env)` (`src/server/features.ts`, exactly `TWIGGY_CHECKOUT=on`), else S1 only. Needs the checkout tables applied. Covered by memory tests and by `test:checkout-db` / `test:checkout-route-db`, which need a disposable `TEST_DATABASE_URL`. R37: `preview_order` adds `closes_soon {closes_at, minutes_left}` when the restaurant's listed hours end within 60 minutes (`closingSoon`, India time). It is information only; `is_open` still decides ordering. R48: for a client on protocol 2026-07-28 with form elicitation, `placeOrder` in `src/mcp/sdkServer.ts` asks the second confirmation as a stateless `input_required` form (D-21); other clients keep the two-call challenge. R51: such a client also gets a one-click order form first (`confirmForm`), so the person's own click is the yes; above ₹2,000 the second form still follows separately (D-24). |
| Eligibility and allergy boundary | `src/domain/eligibility.ts`, `commerce.ts`, `checkout.ts` | **Implemented (R46, D-17).** A dish whose tags list one of the user's allergens is always refused (`ALLERGEN_CONFLICT`). Other dishes are allowed, and every result for an allergy user carries `active_restrictions.allergen_note`, the tag limit to show the user. Dishes and cart lines whose name suggests an allergen carry `name_suggests` (`nameHints.ts`) and sort last. Only an unrecognised allergy label still refuses everything (`UNSUPPORTED_ALLERGEN`). `allergen_tags_acknowledged` now records the saved "don't ask me in each chat" consent. See §5. |
| Genie screen (R41, live) | `app/(genie)/genie/{page.tsx,view.ts,genie.module.css}`, `app/icons.tsx`, `app/ThemeToggle.tsx`, `app/global.css` | **Built.** Tokens (porcelain/graphite, pine, clay), inline outline icons, one sun/moon `role=switch` theme control, tool activity folded into one readable line (expands to MCP names and statuses), image-free dish cards, decluttered cart. Internal ids are never drawn: `friendly()` cleans server text for display while `data-text` keeps it exactly; cards carry the restaurant name (`place`) from the controller. |
| Voice (R42 bonus, live) | `app/(genie)/genie/voice.ts`, `page.tsx` | **Built.** Browser Web Speech API only (no package or key): `en-IN` recognition sends the transcript like a typed message; `speechSynthesis` reads replies. A consent word, or anything said while a review waits, is put in the box instead of sent. **R50 (D-23):** an optional natural voice. `VoicePanel.tsx` asks before a 99 MB download; `naturalVoice.ts` and `public/voice/natural-voice.worker.js` run Kokoro-82M in a worker with WebAssembly threads. Cross-origin isolation is set in `next.config.ts`. **R55, R61:** the Voice responses panel and speaker toggle; with Voice responses off nothing is read aloud, even after voice input, and the panel has a close button (D-30, D-39). |
| Group orders (R42–R60 bonus, live) | `src/domain/group.ts`, `src/db/{groups.ts,groups.sql}`, `src/server/{groupRoute,groupStream}.ts`, `app/api/group/{route,stream/route}.ts`, `app/(genie)/group/*`, `app/(genie)/genie/GroupPanel.tsx` | **Live.** Switching the cart to **Group order** makes a link at once (60 minutes from the page; the server accepts 30 minutes to 3 hours). The 256-bit token sits in the URL fragment and only its SHA-256 digest is stored; one open link per host, up to eight friends, ten portions each. Friends' dishes go into the host's cart through `commerce.addToCart`. **R59:** each person's portion is checked against their own diet and allergens; the host's diet is waived for a friend's portion only, while the host's allergens, address and budget apply to the whole order. **R58:** members and attribution (`tg_group_members`), cancel that keeps the pre-group dishes (`tg_group_state`). **R60:** changes are pushed over `POST /api/group/stream` (a one-query stamp checked every second; the full view re-read only on change), with 3 s polling as the watchdog when the stream is down. Only the host reviews and places. See D-15, D-32, D-33, D-35. |
| Weather suggestions (R42 bonus, live) | `src/agent/weather.ts`, `mealFor()` in `genie.ts`, `chat.ts`, `app/api/chat/route.ts` | **Built.** Open-Meteo current weather for the session's city (public city-centre coordinates only), 1.5 s timeout, 20-minute cache, failures fall back to time of day. Changes only the starting cuisine of an open suggestion; skipped for button commands. |
| Preference memory (G2) | `src/agent/memoryStore.ts`, `src/db/preferences.sql`, `createChat({memory})` | **Implemented (R32).** One `tg_preferences` row per account holds likes, dislikes, spice, the order-history opt-in and up to five order ids (≤ 8 KiB JSON, no restrictions). A session's first conversation loads it through the live session digest; a changed value is saved after the turn (best effort). Malformed rows read as absent. |
| Eval token | `app/api/eval/token/route.ts`, `src/auth/eval.ts` | **Implemented.** Creates a fresh synthetic user plus a 24 h bearer from `{diet, allergens, city, budget}`. |
| Web accounts | `app/api/auth/route.ts`, `src/auth/accounts.ts`, `src/db/accounts.{ts,sql}`, `app/(genie)/account/page.tsx` | **Implemented** (sign-up, log-in, profile edit, log-out; HttpOnly SameSite=Strict cookie session). R40: sign-up and log-in continue to `/genie`. A saved profile stays on the page with a confirmation and an **Open Genie** button. The header links to Genie. |
| Genie page | `app/(genie)/genie/{page.tsx,view.ts}`, `app/(genie)/{session,allergyNotice}.ts` | **Implemented.** Syncs the server cart and streams chat turns (trace, choices, cart, preview). Chat input is enabled only when the server reports a configured model. Discloses that messages may go to an external provider. Covers bounded requests, account-switch and profile-save invalidation, and capability-accurate restriction notices. One-click Add, − / + steppers and Place order / Cancel send ordinary chat commands (R31). The review card shows a closing-time line that counts down (R37). |
| Navigation, Profile and Group tabs (R59) | `app/(genie)/{MainNav.tsx,nav.ts}`, `app/(genie)/account/page.tsx`, `app/(genie)/group/GroupHub.tsx` | **Live.** One Genie · Orders · Group · Profile bar on every page (a bottom tab bar on phones). Profile has section links over one form with one save. The Group tab opens your open group, or explains how to start one. |
| Review order (R59) | `app/(genie)/genie/{ReviewOrder.tsx,review.ts}` | **Live.** Cart → Review order (`/genie?view=review`) → Place order, from the server's `preview_order`. Place order sends the same "yes" as the chat, so the confirmation, unchanged-cart, allergy and second-confirmation checks all apply; a cart change asks for a fresh review. |
| Orders page (R59, R61, R65) | `app/(genie)/orders/{page.tsx,list.ts}`, `app/api/orders/route.ts`, `src/server/ordersRoute.ts`, `app/(genie)/OrderTracker.tsx` | **Live.** The signed-in user's simulated orders with All, Personal and Group filters, a details panel with a five-step timeline, and live status for active orders through `/api/track` (`useTrack`). **Reorder** (D-43) sends one exact command that the controller checks against today's menu and the person's restrictions; it fills the cart and opens Review order, and never places an order. |
| Stop and the budget field (R59) | `app/(genie)/genie/{page.tsx,BudgetBar.tsx}` | **Live.** Stop aborts a pending turn and says that a finished change or order still stands, then re-reads the cart. **Increase budget** is an inline field in the cart; Apply saves it to the profile. |
| Suggestion chips and prediction (R35, R44) | `src/agent/suggest.ts`, `createOpenAICompatibleSuggester` in `src/agent/openai.server.ts`, `nextOptions`/`suggestInput` and the end of `turn()` in `src/agent/genie.ts`, `src/agent/starters.ts` | After the turn, one small AI call writes up to 3 chips (first = predicted next message, shown greyed in the message box). Its context is full, lean or nothing depending on the provider's rate-limit headers. `chipText` filters every chip on the server and again in the page. Code alone sets Yes/No during review, 1/2 for portions, and nothing during pauses; with no AI it picks mood, order and history-aware chips and rotates a general pair. See D-16. |
| Design system and themes | `app/global.css`, `app/{theme.ts,ThemeToggle.tsx,theme.module.css}`, `app/layout.tsx` | **Implemented (R36, R38).** Shared colour, radius and motion tokens, plus focus, hover, pressed and disabled states (WCAG 2.2). System / Light / Dark is saved on the device. A pre-paint script in `<head>` sets `data-theme` before first paint. Every colour has a contrast-checked dark value, and a unit test keeps the two themes in step. |
| Chat route and controller | `app/api/chat/route.ts`, `src/agent/{chat,genie,safety,selection,preferences,availability,contract}.ts` | **Default-off.** `modelFromEnv` (`src/server/model.server.ts`) returns disabled, `local` or a configured provider. When disabled, chat messages get HTTP 503 before any conversation logic, and sync still works. **Three layers (R35):**<ol><li>Exact commands skip the AI.</li><li>Every other message goes to the AI planner, which proposes one of 13 closed actions.</li><li>The controller checks and runs it, and an optional writer phrases the reply from verified facts.</li></ol>Search results are matched on dish name and cuisine: a word found only in a restaurant's name doesn't count as a dish match unless the user is plainly naming that restaurant (R39). Tested with scripted proposals (`tests/agent/*`), end-to-end on the loopback stack, and on the Groq free tier (R35). |
| Chat checkout | `src/agent/mcp.ts` (`openMcp(..., {checkout})`) | **Default-off.** Follows the same `TWIGGY_CHECKOUT` switch. When off, the agent never calls S2 tools, even if a server advertises them. |
| Planners and writer | `src/agent/planner.ts`, `src/server/model.server.ts`, `src/agent/{provider,gemini,openai}.server.ts` | **Local rule planner:** implemented. It is deterministic, needs no network or key, and is also the automatic fallback when a hosted planner fails or is rate-limited (`GENIE_FALLBACK`, on by default). **Groq** (`openai.server.ts`, OpenAI-compatible; the xAI entry was removed in R45) and **Gemini** (`gemini.server.ts`) share one contract: one action from the closed set, every argument schema-checked, restaurant prose never sent, placement never an action. Groq `openai/gpt-oss-120b` was measured on the free tier in R35 ([quality scorecard](docs/quality-scorecard.md)); Gemini answered live earlier. The **writer** (`GENIE_WRITER_MODEL`, Groq only) phrases replies about search results. Code checks every sentence, and code (not the writer) states what was searched and which limits apply. Keys are read on the server only and sent only in a request header. |
| ETA | `src/domain/eta.ts`, `ETA_MODEL` in `src/domain/types.ts` | **Simulated.** Haversine distance × road factor ÷ fixed speed, plus prep time. Addresses use a labelled **city centroid** (`src/auth/delivery.ts`); there is no geocoding or traffic. |
| Live tracking push (G3) | `app/api/track/route.ts`, `src/agent/tracking.ts`, `OrderTracker` in `app/(genie)/genie/page.tsx` | **Implemented (R31).** Server-Sent Events. After a placement the controller emits an `order` event and the page opens `GET /api/track?order=…`. The route reads the order through the signed-in user's own `track_order` every 3 s and pushes a `status` frame only when something changes: status, timeline and ETA, with no restaurant text or address. It sends `end` at DELIVERED or CANCELLED, and closes itself at about 55 s (`maxDuration` 60) so EventSource reconnects with a fresh snapshot. It refuses cross-site requests (403), a missing session (401) and bad ids (400). Another user's order returns a `problem` frame with no details. Read-only. |
| Order lifecycle | `src/domain/orderTimeline.ts` | **Simulated.** Status is derived from the placed snapshot and the clock: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Cancellation is allowed while PLACED or ACCEPTED. No background jobs. |
| Test kitchen | `tests/integration/preview/*` (`npm run preview:offline`) | **Test harness.** Loopback only, in-memory, fixed clock and fixture identities. Calls S1 handlers in process through test paths. It is not the public `/mcp` contract. |
| M6 evaluation | `src/eval/{intents,runner,score}.ts`, `scripts/eval-stack.ts` | **Implemented.** 40 intents through the real controller, `/mcp` and PostgreSQL. R46–R47, 0 violations in every run: rule planner 39/40, Groq 39/40, Gemini 34/40, a forced Groq → Gemini switch 34/40 (before the R47 "make it two" fix) and both forced to fail 39/40. R47 also added `scripts/mcp-harness.ts`: 15 brief-style MCP tasks for an outside agent, with an independent judge (`src/eval/mcpTasks.ts`). R48: 4 multi-turn edit tasks, a model-played user (`--user llm`) and an elicitation mode (`--elicit`). See the README. |

## 3. Data model

### PostgreSQL (`src/db/schema.sql`, applied by `npm run seed`)

| Table | Key | Contents and constraints |
|---|---|---|
| `tg_restaurants` | `id` | `data jsonb` (id must match). 120 rows: 20 in each of six cities. |
| `tg_dishes` | `id` | `restaurant_id` FK; `data jsonb` with `veg_type`, `jain_friendly`, `allergens` (7 possible tags), price, spice, prep, rating. 3,000 rows; 875 have an empty tag list, which does not mean allergen-free. |
| `tg_users` | `id` | `profile jsonb`. CHECKs: `diet ∈ {veg, nonveg, jain, eggetarian}`; `allergens` and `unrecognizedAllergens` are arrays; `profileVersion > 0`; budget range; `address` and `city` present. |
| `tg_sessions` | `digest` (SHA-256 hex) | `user_id` FK, `expires_at`, `revoked_at`. Stores only the token digest. |
| `tg_carts` / `tg_lines` | `user_id` / (`user_id`, `dish_id`) | Cart `version` for optimistic concurrency; quantity 1–50 per line. Writes are conditional on the version (`expected_version`). |

### Additional schemas (apply after `schema.sql`)

All six schema files are applied on the production Neon database; R58's two group tables were added on 27 Dec, before that deploy. Locally, apply them to a development or disposable database.
- `src/db/accounts.sql`, `tg_web_accounts`: username (`^[a-z0-9_]{3,32}$`), 16-byte salt, 32-byte verifier.
- `src/checkout-store/schema.sql`:
  - `tg_confirmations`: bound to `cart_version`, `profile_version`, `restaurant_id`, line snapshot, `total`, optional `max_total`, `expires_at`, single-use `used_at`.
  - `tg_challenges`: a one-use reconfirmation for orders above ₹2,000 or over budget.
  - `tg_orders`: an immutable snapshot that includes `prep_minutes + travel_minutes = eta_minutes`. `confirmation_id` is unique, so one confirmation gives at most one order.

### Chat-session memory (`src/db/chat.sql`, `src/agent/chatStore.ts`)

- **`tg_chat_sessions`**: one row per signed-in web session, keyed by `session_digest` (FK to `tg_sessions`, cascade on delete).
  - Columns: `version` (compare-and-set), `cursor`, `profile_version`, `expires_ms`, a turn lease `busy_until_ms`, and `state jsonb` (at most 256 KiB).
  - The state holds the history, chat-stated restrictions and holds, tastes, choices and any pending approval. The codec turns `Set`s into tagged arrays. Malformed state decodes to a fresh conversation with no approval.
- **Writes are compare-and-set**: `UPDATE … WHERE version=$v`, or `INSERT … ON CONFLICT DO UPDATE … WHERE` the old row expired and is idle. Of two racing requests exactly one wins; the loser gets 409.
- **Leases.** A turn claims a 60 s lease (the turn aborts at 45 s). The claimed copy is stored **without** the pending approval. The new cursor is issued only after the final write succeeds against the claimed version.
- **Expiry and reset.** Rows expire with the session. A throttled sweep deletes expired idle rows and rows of revoked or expired sessions. A profile change clears approvals and choices, as before.
- **Why.** Serverless instances share no memory (see §7), and the old per-process map lost conversations between instances.
- **Memory store.** Tests and single-process runs use the in-memory store, with the same contract and codec.

### Group orders (`src/db/groups.sql`, `src/db/groups.ts`, R42)

- **`tg_groups`**: `token_digest` (SHA-256 hex, primary key), `host_user_id` FK to `tg_users` (cascade), `restaurant_id`, `expires_at`, `closed_at`. A partial unique index allows one open link per host.
- **`tg_group_items`**: who added what (`token_digest`, `user_id`, `display_name` 1–30 chars, `dish_id`, `quantity` 1–10). Display and "remove my item" only: the dishes themselves live in the host's `tg_carts` row.
- **`tg_group_members`** (R58): who has joined a link, with the display name they chose, in join order.
- **`tg_group_state`** (R58): the host's cart when the link was made (`baseline`), so a cancel removes only what was added since, and `cancelled_at`.

### Preference memory (`src/db/preferences.sql`, `src/agent/memoryStore.ts`, R32)

- **`tg_preferences`**: one row per account (`user_id` FK to `tg_users`, cascade on delete); `memory jsonb` is an object of at most 8 KiB.
- **Reads and writes go through the session digest.** `load` and `save` join `tg_sessions` for a live, unrevoked session, so a revoked or unknown cookie neither reads nor writes. Last write wins: these are preferences, not money.
- **Contents.** Likes, dislikes, spice, the order-history opt-in and up to five order ids (dropped when the opt-in is off). Never diet, allergens, chat restrictions or approvals.

- **Browser view state** (`app/(genie)/genie/view.ts`). The UI mirrors the server cart only. The cart shown always comes from `view_cart`.

## 4. Key flows

**Tool call (any client).**
1. `POST /mcp` passes the HTTP gate: method, then body size, then Origin allow-list, then bearer.
2. The bearer digest resolves to a user.
3. A per-request SDK server handles the call.
4. The registry validates arguments and calls the domain with that user.
5. Errors are structured, and thrown errors are redacted. Nothing is retried.

**Chat turn.**
1. The browser posts the message with its cookie.
2. The server derives the session key, claims the chat-session lease, and opens MCP to its own `/mcp` with the server-held bearer.
3. **Fast path:** exact commands skip the AI. These are the button texts `add 1 D####`, `set D#### to N`, `remove D####`, `checkout`, `yes` / `no`, `start new chat`, plus "show more" and a few others. Each becomes a local proposal, and every eligibility, budget, price-drift and consent check still runs, so a button has no more authority than typed text (R31).
4. **Layer 1:** any other message is first rewritten by the versioned Hinglish/spelling lexicon (`normalizeLexicon`, which never adds or removes a restriction). It then goes to the planner with context-minimised input: restaurant text from tools is dropped before the model sees it. The model returns **one proposal**; if it fails, the rule planner answers.
5. **Layer 2:** the controller validates the proposal against the tool allow-list, current choices, cart snapshot and restrictions, then calls tools through `/mcp`.
6. **Layer 3 (optional):** the writer phrases the reply from verified facts. Any sentence the facts don't support falls back to the template.
7. Events stream back as NDJSON: trace, cart, choices, preview, text, order, done. The `done` frame carries the next-prompt chips, and on the opening sync the welcome chips.
8. The browser drops a late result if the account or profile changed meanwhile (`sessionGuard` in `view.ts`).

**Checkout (`TWIGGY_CHECKOUT=on`).**
1. `preview_order` re-reads the locked profile and cart and re-checks eligibility.
2. It issues a confirmation valid for 10 minutes, bound to the cart version, profile version, restaurant and total.
3. `place_order` re-checks everything. Above ₹2,000 or over budget, the first call only creates a challenge (or, for a client with form elicitation, asks the user through a form: R48). R51: for that client, every order first shows a one-click order form, and declining places nothing (`CONFIRMATION_DECLINED`).
4. A stated `max_total` is a hard cap.
5. Placement consumes the confirmation, writes one order and clears the cart in one transaction (`checkout.ts` header).
6. The chat controller additionally requires an explicit "yes" after a shown preview, and a second "yes" to a server challenge.

**Group sync (R60).**
1. Every open group page (the host's Genie cart and each friend's `/group` page) opens `POST /api/group/stream` with the token in the body, never in a URL.
2. The stream sends the full view at once. Then, every second, it checks a one-query stamp: cart version, members, attributed portions, and whether the link is open.
3. It re-reads and sends the view only when the stamp changes. It pings while quiet and ends after 25 s; the page reconnects.
4. While no frame has arrived for 15 s, the page polls instead (3 s, backing off after failures). A temporary failure keeps the last good view under "Reconnecting…"; only a definite answer (closed, cancelled, signed out) replaces it.
5. Read-only tools take `FOR SHARE` on the profile row, and writes keep `FOR UPDATE`. Readers don't block each other but never see a profile that is mid-change (R59, D-33).

**Search fallbacks (controller).** No results returns an honest response and never changes the request silently:
1. If soft preferences (`min_spice`, `min_rating`, `cuisine`) emptied the list, search once without them and name what was relaxed.
2. If the dish words themselves find nothing, say the dish isn't on any open menu near the user and offer labelled *different* dishes. Sweet requests ("something sweet", "dessert", "mithai") search the Desserts cuisine; savoury requests leave dessert shops out of the alternatives unless nothing else fits (R37, R39).

Price cap, delivery time, diet and allergy rules are never relaxed. Nothing is added until the user picks.

**Milder swap (R34).** "Swap the paneer for something less spicy" offers dishes from the same restaurant with a lower spice level, within the price cap. The pick is one `add_to_cart` call with `replace_dish_id`, which replaces the line and keeps its portions in one write; a stale cart version changes nothing.

## 5. Trade-offs

- **Allergy rule: tags block, everything else asks once (R46, owner decision of 25 Dec, D-17 / PD-27).** Tags are incomplete, so the system never calls a dish safe.
  - A dish whose tags list the allergen is always refused, in chat, the group cart and every MCP tool.
  - Any other dish needs one yes per chat, after Genie states that tags can't confirm every ingredient or kitchen cross-contact. The yes is a pending `allergen` approval bound to the cart snapshot, including the saved restrictions.
  - A dish whose name suggests the allergen (naan → wheat, paneer → milk) is labelled, listed last and asked about per dish.
  - Chat-stated allergies follow the same rule for that conversation only. Only an unrecognised label pauses.
  - Over MCP, `allergen_note` is in every result and placement after the preview is the yes.
  - Cost: one question per chat; the risk on untagged dishes is the user's informed choice.
  - Earlier rules (R18 blanket pause, R32 opt-in) are superseded.
- **Conversation-long chat holds, with exits.** Wording that looks like an unverifiable dietary or health requirement holds ordering until a new conversation.
  - R31 keeps that rule and adds exits: plain removals, viewing the cart, tracking, and **Start new chat** (clears chat-only limits and burns any pending preview; the cart and saved profile stay).
  - R31 widened the ordinary vocabulary (request words and catalogue dish words) and reads "no rush" or "not too spicy" as timing or spice. Avoidance phrasing and health words still hold.
  - Known false positives: "boneless chicken", "salted lassi", "diet coke", "low price meals".
  - R31c: a short, plain request for an unfamiliar dish name ("cake", "burger") is searched as a dish name instead of held. Medical words (EpiPen, asthma, doctor, baby) and dietary qualifiers ("eggless cake", "sugar free cake") still hold. If the dish is not on any menu, Genie names it, says it can’t be ordered, and offers alternatives that keep every hard limit (desserts first for sweet requests). Nothing is added until the user picks one.
  - Detection is limited English pattern matching. It can miss requests or hold ordinary ones.
- **Agent through its own MCP endpoint instead of direct domain calls.** One contract and one set of checks for the agent and external clients, at the cost of an extra loopback hop per tool call.
- **Stateless MCP instead of sessions.** It is simpler to reason about and avoids state leaking across users, but every request re-authenticates and rebuilds the server.
- **Model as proposer, controller as decider.** Safety does not depend on model obedience. The cost is a large deterministic controller (`genie.ts`) with a limited vocabulary.
- **Simulated ETA and lifecycle instead of live data.** Results are reproducible and need no background jobs, but they are not real delivery estimates.
- **Environment switches, default off,** for the planner and for checkout. A misconfigured deploy degrades to a read-only cart, not to unguarded ordering.
- **A deterministic local planner next to the LLM adapters.** The demo, CI and M6 run with no key or cost, and are reproducible, and the same planner is the live fallback. The cost is narrow English coverage when it answers alone.
- **AI first, code decides (R35).** The AI reads open phrasing and Hinglish better than rules, but costs latency and a shared free-tier quota. Exact commands skip it, and the rule planner takes over when it fails, so the live link keeps working without a key or quota.
- **AI-written chips, checked by code (R44).** The AI writes the next-step chips in its own words (on by default for Groq, `GENIE_AI_CHIPS=off` to stop), and its context shrinks as the free quota runs low. Code filters every chip, sets Yes and No while an order waits for approval, and picks the chips itself when the AI isn't available. The cost is one small AI call per reply.
- **Dish-only matching (R39).** Matching on dish name and cuisine stops "biryani" from returning a dessert shop's Rasmalai. The cost: a single word from a restaurant's name no longer lists its dishes; two words, its number, or "from <restaurant>" does.
- **Theme saved on the device, not the account (R38).** Pages stay static and no schema change is needed, but the choice doesn't follow the user to another browser.
- **A pushed group stream instead of WebSockets or LISTEN/NOTIFY (R60).** Vercel functions can't hold WebSockets, and the pooled Neon connection can't keep a listener. The stream costs one small query a second per open page, and polling takes over if a proxy buffers it.
- **One function region next to the database (R60).** A turn makes about 35 sequential database round trips, so the functions moved to sin1 beside Neon. The planner call to Groq now crosses the distance instead, once or twice per turn.
- **JSONB rows with CHECKs instead of fully normalised tables.** Close to the supplied dataset shape. Fewer joins, less schema-level typing.

## 6. Validation status

**Done:**
- **Deployed HTTPS environment** (Vercel and Neon) with all schemas applied. After each push, the pages return 200, `/mcp` answers 401 without a bearer, and a foreign Origin gets 403.
- **Live link in a private (incognito) window:** checked by the owner on 25 Dec 2026, after the R36–R39 deploy.
- **One live-LLM run on the Groq free tier (R35):** everyday phrases and the 40 intents, with latency and rate-limit headers recorded.
- **Headless-browser checks on a loopback production build** for the Genie, account and home pages, in both themes and at phone width (R34–R40), and for navigation, Review order, group orders, voice and the budget control (R41–R60). The README lists them.
- **The 40 intents on the live site (R52):** 39/40, 0 violations, with the scripted MCP harness 19/19 on the live `/mcp`.
- **Live after the R60 deploy (27 Dec 2026):** functions answer from sin1; three timed turns (AI-planned search 3.5 s, add 1.3 s, page sync 2.4 s; before, mean 8.6 s per turn); a friend's adds reached the host's open page in 243, 851 and 33 ms, and a cancel in 0.67 s.
- **Repeated trials (R60):** the rule planner over 4 conversation histories (pass^4 39/40) and a hostile planner (pass^5 20/20, 1,000 turns, 600 direct MCP attacks), 0 violations.
- **A real MCP client:** MCP Inspector on the local stack: the CLI for `tools/list` and `tools/call` (R34), and v2.20.0's UI for the second-confirmation and one-click forms (R49, R51).
- **Checked by the owner on the live site (27 Dec 2026), reported as working:** placing a simulated order from **Review order**, voice ordering with a real microphone and speakers, a weather-based suggestion, the **Increase budget** field, and MCP Inspector against the live `/mcp`.
- **A group test on the live site (27 Dec 2026), as the owner observed it:** a vegetarian host's group, where a non-vegetarian friend joined and added Chicken Kathi Roll; the host's review explained that the dish was outside the host's diet but allowed by the friend's, and the host placed the simulated ₹442 order.

**Design limits (by choice for this build):**
- No password recovery, and no shared rate limiter: login throttling is held in each server instance's memory. Username and passphrase only (no Google Sign-In).
- ETA and delivery are simulated, from a city-centre estimate without geocoding or traffic.
- Menu tags are the only allergen data. Relaxing the allergy boundary would need a verified ingredient and cross-contact source.

## 7. Design references

The design follows published patterns rather than relying on model obedience:
- **Action-selector / plan-then-execute with context minimisation:** Beurer-Kellner et al., *Design Patterns for Securing LLM Agents against Prompt Injections* (arXiv 2506.08837).
  - The model returns one action from a fixed set.
  - Restaurant prose never reaches it.
  - The controller and server validate every argument.
  - Placement is never a model action.
- **Human-in-the-loop for financial actions:** OWASP MCP Security Cheat Sheet.
  - Server-issued, single-use, expiring confirmation ids.
  - A second challenge above ₹2,000 or the budget.
- **Tool annotations treated as hints, not controls:** MCP tool-annotations guidance.
  - `place_order` and `cancel_order` are marked `destructiveHint`.
  - Enforcement lives in the server.
- **Excessive agency / least privilege:** OWASP Top 10 for LLM Applications.
  - The chat agent uses the same bearer-scoped `/mcp` contract as any external client.
  - It cannot reach S2 unless the server switch is on.
- **Shared state outside the function instance (chat-session memory):**
  - [Vercel Fluid compute](https://vercel.com/docs/fluid-compute) shares an instance between invocations, but promises no persistence or affinity. So conversation state lives in PostgreSQL, not process memory.
  - [PostgreSQL Read Committed](https://www.postgresql.org/docs/17/transaction-iso.html): a second concurrent `UPDATE` waits, then re-evaluates its `WHERE` (`version=$v`) on the new row. That makes compare-and-set safe without explicit locks.
  - [PostgreSQL `INSERT … ON CONFLICT`](https://www.postgresql.org/docs/17/sql-insert.html) guarantees an atomic insert-or-update. Rows failing the `DO UPDATE … WHERE` are not updated.
  - [Neon connection pooling](https://neon.com/docs/connect/connection-pooling) uses PgBouncer in transaction mode, without session `SET`, SQL-level `PREPARE` or advisory locks. The store uses single parameterised statements only, so it works through the pooled URL.
  - Neon recommends a direct (non-pooled) connection for schema migrations.
- **Evaluation by observed state, plus consistency:** Yao et al., *τ-bench* (arXiv 2406.12045).
  - Scoring reads tool events, cart and preview state, with violations counted separately from success.
  - pass^k matters once a stochastic LLM planner is measured.
- **Live push on serverless (G3):** [Vercel streaming functions](https://vercel.com/docs/functions/streaming-functions) and [function duration](https://vercel.com/docs/functions/configuring-functions/duration). Vercel's [WebSockets guidance](https://vercel.com/docs/functions/websockets) points one-way updates to SSE. Streams count toward `maxDuration`, so the route closes itself before 60 s and EventSource reconnects. Order status is a pure function of the stored timestamps (`statusAt()`), so no background job or pub/sub is needed.
- **Research behind R31:** `reports/MCP food ordering agents.md` (internal, not published) compares Swiggy's and Zomato's official MCP servers, community quick-commerce servers, ACP / UCP / AP2 / Shopify checkout, MCP spec 2026-07-28 and the TS SDK v2. It scores each technique against this stack.
