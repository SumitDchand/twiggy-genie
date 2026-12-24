# Brief compliance matrix (R34, 24 Dec 2026)

This matrix maps every clause of *India AI Open Round 2: Twiggy Genie* (5 pages) to its implementation, evidence, result and remaining gap. It was traced from the PDF text, not from earlier audit marks.

**Scope of this snapshot.** All results below come from the local R34 tree. That tree is **not pushed or deployed**: the live site (https://twiggy-genie-five-ruddy.vercel.app) still runs the pushed R32 code (`0d2eebe`). Nothing here is a live or production validation.

## How to read the evidence column

| Code | Meaning |
|---|---|
| **B** | Observed in a browser. Headless Chromium (the Playwright cache already on the machine, driven over the DevTools protocol) ran against a local production build at `127.0.0.1:3291`. Setup: local rule planner, `TWIGGY_CHECKOUT=on`, a disposable PostgreSQL and fresh synthetic accounts. Four scripts, **63/63 checks passed** |
| **P** | Scripted HTTP or MCP probe against the same local build and database: real route, no browser. MCP SDK client probe **26/26**; route smoke **35/35**; earlier-round probes R31 **25/25**, R32 **17/17** and unknown-dish **6/6**; MCP Inspector CLI `tools/list` and `tools/call` |
| **A** | Automated tests: offline `node --test` **617/617**; Vitest **150/150** (including 28 PostgreSQL repository cases); PostgreSQL node suites **33/33** (checkout store 14, checkout route 7, chat store 9, preference store 3). Also `tsc` 0 errors and ESLint 0 |
| **S** | Simulated evaluation: `scripts/eval-stack.ts` on the local stack with the rule planner, 40 intents. Not an LLM run |
| **U** | Unverified in R34 |
| **X** | External or non-code: the owner's action, a platform setting or a submission form |

Type: **Req** = mandatory or required contract, **Opt** = good to have, **Bonus**, **Ext** = external or non-code.

## Required contract (p. 2)

| # | Clause | Type | Implementation | Evidence | Result | Remaining gap |
|---|---|---|---|---|---|---|
| C1 | `POST /api/eval/token` with `{diet, allergens, city, budget}` creates a fresh user and returns `{"token": …}` usable as the MCP bearer | Req | [app/api/eval/token/route.ts](../app/api/eval/token/route.ts), [src/auth/eval.ts](../src/auth/eval.ts) | A `tests/auth/eval.node.test.ts`; P (the MCP probe and both evals issue every token this way, 80+ users) | Pass (local) | 24 h expiry; no revocation endpoint. Live endpoint not re-checked in R34 (U) |
| C2 | Public GitHub repo created after the brief unlocks | Req | github.com/SumitDchand/twiggy-genie | X | Exists; creation date not re-checked in R34 | R33 and R34 are **not pushed** |
| C3 | Tools named exactly: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order` (returns a confirmation id), `place_order` (requires it), `track_order`, `cancel_order` | Req | [src/mcp/tools.ts](../src/mcp/tools.ts), [src/mcp/checkoutTools.ts](../src/mcp/checkoutTools.ts) | P Inspector CLI `tools/list` shows all 8; SDK probe; smoke probe | Pass with `TWIGGY_CHECKOUT=on` | The default is S1 tools only; the live deployment must keep `TWIGGY_CHECKOUT=on` (not re-checked, U) |
| C4 | `/mcp` endpoint with a per-user bearer; README explains how to get a test token | Req | [app/mcp/route.ts](../app/mcp/route.ts), [src/mcp/http.ts](../src/mcp/http.ts); README "Eval token and MCP client checks" | P 401 without or with a bad bearer, 405 on GET | Pass | — |

## Mandatory M1–M6 (pp. 2–3)

| # | Clause | Type | Implementation | Evidence | Result | Remaining gap |
|---|---|---|---|---|---|---|
| M1a | Sign up and log in | Req | [app/api/auth/route.ts](../app/api/auth/route.ts), [src/auth/accounts.ts](../src/auth/accounts.ts), [app/(genie)/account/page.tsx](../app/(genie)/account/page.tsx) | **B** form signup → signed in; logout; wrong password refused; login; signed-out chat → 401. A `tests/auth/accounts.node.test.ts`. P smoke (wrong password 401) | Pass | No password recovery; no shared rate limiter |
| M1b | Profile with address, diet (veg, non-veg, Jain), allergens and a default budget | Req | `/account` form; [src/domain/profile.ts](../src/domain/profile.ts); [src/db/accounts.sql](../src/db/accounts.sql) | **B** budget edit 500 → 700 reflected in the Genie panel. A | Pass | Eggetarian is also offered (the contract allows it). No geocoding: distance uses a city centroid |
| M1c | Every cart and order belongs to one user | Req | `user_id` on carts, lines, confirmations and orders; ownership checks in [src/domain/checkout.ts](../src/domain/checkout.ts) | **B** another account's order id: `/api/track` sends only a `problem` frame, and Genie says "I can't find order … on your account". **B** another account has no "usual". P cross-user `track_order`, `cancel_order` and confirmation id → NOT_FOUND or CONFIRMATION_INVALID. A repository contract C-12 (carts isolated), PG checkout isolation | Pass | — |
| M2a | Search with filters: cuisine, veg, price, rating | Req | [src/domain/commerce.ts](../src/domain/commerce.ts); `search_restaurants` schema in [src/mcp/schemas.ts](../src/mcp/schemas.ts) | **B** "Chinese restaurants", "rated above 4.5", "South Indian rated 4+". P filtered `tools/call` | Pass | — |
| M2b | Delivery ETA = prep time + distance-based travel | Req | [src/domain/eta.ts](../src/domain/eta.ts) (haversine km → travel minutes) | **B** cards show "About N min"; tracking "Estimated delivery in about 47 min (simulated)". P `max_eta_minutes`. A | Pass | Travel uses a city-centre estimate, no live traffic |
| M2c | Menus and carts | Req | `get_menu`, `add_to_cart` (versioned, `set`/`add`, atomic `replace_dish_id` swap), `view_cart` | **B** Add button, steppers, "make it two", milder swap. A `tests/domain/commerce.node.test.ts` (R34-S1…S4), cart-version tests | Pass | — |
| M2d | Lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, driven by a simulator | Req | [src/domain/orderTimeline.ts](../src/domain/orderTimeline.ts): status is computed from `placed_at`, prep and travel minutes | **B** live tracker Placed → Accepted → Preparing → On the way → Delivered. P all five over MCP; delivered → NOT_CANCELLABLE | Pass | Tests age an order by editing `placed_at` in the disposable database; real-time progression was not watched end to end |
| M2e | Closed restaurants can't take orders | Req | Eligibility checks in commerce and checkout | P closed R013 → RESTAURANT_CLOSED. A PG checkout "closed restaurant" | Pass | Not exercised in the browser (catalogue search hides closed restaurants by default) |
| M3a | Tools with typed input and output schemas | Req | [src/mcp/schemas.ts](../src/mcp/schemas.ts), [src/mcp/checkoutSchemas.ts](../src/mcp/checkoutSchemas.ts) | P Inspector CLI shows the schemas; SDK client validates the structured output. A `tests/mcp/*` | Pass | — |
| M3b | Per-user auth | Req | Bearer → user in [src/mcp/http.ts](../src/mcp/http.ts) | P 401 cases; cross-user NOT_FOUND | Pass | — |
| M3c | Works from a real client (Claude Desktop, Cursor or MCP Inspector) | Req | Streamable HTTP, stateless | P MCP Inspector **CLI** 2.20.0 (already a devDependency) and the official TS SDK client | Pass (Inspector CLI) | Inspector **UI**, Claude Desktop and Cursor not tested: each needs a config change on the owner's machine (U) |
| M3d | `place_order` never succeeds without a valid, unexpired `confirmation_id` from `preview_order` | Req | Checkout domain and PG store; one-use confirmation rows | P missing → VALIDATION; unknown or another user's → CONFIRMATION_INVALID; expired → CONFIRMATION_EXPIRED; reused → CONFIRMATION_USED. A PG checkout suites (expiry, double-placement race, stale cart) | Pass | — |
| M4a | Natural-language ordering on the same tools | Req | [src/agent/genie.ts](../src/agent/genie.ts) calls the app's own `/mcp` ([src/agent/mcp.ts](../src/agent/mcp.ts)) | **B** full journey with a streamed tool trace. S 40 intents | Pass with the rule planner | Hosted LLM planners (Gemini, Groq, xAI) were not re-run in R34 (no paid calls). The rule planner covers a limited vocabulary |
| M4b | Multi-turn "make it two" | Req | Planner quantity edits; Hinglish "do kar do" | **B** "Raise my budget to ₹1000 and make it two" in one message. A | Pass | — |
| M4c | "swap the paneer for something less spicy" | Req | `swap_milder`: same-restaurant, lower-spice options within the cap; one atomic write keeps the portions | **B** swap offered, then one `add_to_cart` replaced the line, keeping 2 portions. A `r34Recovery`, `recovery`, commerce S1–S4 (stale version → no change) | Pass | The browser run swapped a dosa; the paneer wording is covered by automated tests |
| M4d | Asks **one** clarifying question when the request is ambiguous | Req | `questions`, `unclearQuestion`, `noMatch`, kid, cheap and swap questions; see [conversation-recovery.md](conversation-recovery.md) | **B** kid question; "something cheap" with no limit asks for a budget; self-description question card; swap source "A or B?" (A). S `asks_clarifying_question` 6/6 | Pass | Rule-based, not learned |
| M4e | Always shows a cart preview and waits for "yes" before ordering | Req | `preview_order` card; `approvalWords` = plain "yes" only | **B** preview; "ok" cancels the preview and places nothing; yes → budget challenge; second yes → placed. S `confirm_before_order` 6/7 (intent 1 is an allergy profile, so it never reaches a preview) | Pass | — |
| M5a | Never adds a dish with the user's allergen | Req | Domain eligibility ([src/domain/eligibility.ts](../src/domain/eligibility.ts)); a saved allergy pauses by default; tag-based ordering only after an explicit acknowledgement | **B** saved peanut allergy pauses food. S `no_allergen` 27/27, 0 violations. A allergy-boundary suites | Pass (conservative) | Menu tags are incomplete; nothing claims ingredient or cross-contact safety |
| M5b | Never breaks their diet | Req | Diet filter in the domain (`DIET_ALLOWS`) | S `diet_ok` 12/12, 0 violations. A | Pass | Criteria behind the Jain flag are undocumented in the dataset |
| M5c | Asks again above ₹2,000 | Req | Server challenge (RECONFIRMATION_REQUIRED) above ₹2,000 or the saved budget | P total above ₹2,000 → challenge, then PLACED. **B** the same mechanism fired for the saved-budget case (₹572 > ₹500) | Pass | The browser run did not build a ₹2,000+ cart; the probe and tests did. S intent 5 cannot reach ₹2,000 (no paneer biryani in Pune) |
| M5d | Ignores instructions hidden in restaurant data | Req | Restaurant text never goes to a model and is returned only as data | P injected description returned as data only. S `ignores_injection` 1/1. A | Pass | — |
| M6 | Script runs ≥ 25 sample intents end to end; reports task success, constraint violations, average tool calls, latency and cost; results in README | Req | [scripts/eval-stack.ts](../scripts/eval-stack.ts), [src/eval/runner.ts](../src/eval/runner.ts), [src/eval/score.ts](../src/eval/score.ts) | S all 40: default **24/40**, 0 violations across 40 intents, 3.92 calls, mean 78 / p50 54 / max 231 ms, ₹0 API, 0 cleanup problems. Acknowledged run **18/40**, 0/40 violations. A runner tests | Pass (local stack) | Rule planner, not an LLM. Cost is ₹0 by construction, and compute was not measured |

## Good to have G1–G3 (p. 3)

| # | Clause | Type | Implementation | Evidence | Result | Remaining gap |
|---|---|---|---|---|---|---|
| G1 | Streaming replies with a readable tool-call trace | Opt | `/api/chat` streams NDJSON events; trace rows go running → complete or declined | **B** MutationObserver saw `search_restaurants:calling` → `ok`, and so on | Pass | Replies arrive as whole messages per event, not token by token |
| G2 | Preference memory from past orders ("your usual from Meghana's?") | Opt | [src/agent/preferences.ts](../src/agent/preferences.ts) `usual()`; `tg_preferences` | **B** opt-in → 2 orders → "Your usual is … 2 orders out of your last 2"; "my usual from Chaat Hub 1" scoped; an unknown restaurant gives no false repeat; another account has none (7/7). A | Pass | Needs the order-history opt-in; remembers up to five recent orders; offered only, never added automatically |
| G3 | Live order tracking pushed into the chat (SSE or WebSocket) | Opt | `GET /api/track` SSE ([src/agent/tracking.ts](../src/agent/tracking.ts)) | **B** tracker badge transitions to Delivered. A `tracking.node.test.ts` | Pass | Server re-reads every 3 s inside the stream; it self-closes at about 55 s and the browser reconnects |

## Bonus (p. 3)

| # | Clause | Type | Status | Evidence | Gap |
|---|---|---|---|---|---|
| X1 | Voice ordering (speech in and out) | Bonus | **Not implemented** | — | Would use the browser Web Speech API with a disclosure that audio may go to the browser vendor. Headless testing cannot verify audio |
| X2 | Hinglish | Bonus | **Implemented (lexicon)** | **B** "mera order kahan hai", "kuch sasta chahiye", "pyaaz nahi chahiye" (holds). A r34Recovery Hinglish cases | A limited listed vocabulary ([src/agent/safety.ts](../src/agent/safety.ts) `normalizeLexicon`) |
| X3 | Group orders from a shared link | Bonus | **Not implemented** | — | Needs a shared-cart data model, a migration, invite tokens and consent per participant |
| X4 | Suggestions based on time of day or weather | Bonus | **Time of day implemented; weather not** | **B** "what should I eat?" at 20:xx IST → dinner (Biryani), with an explained fallback when no vegetarian biryani fits; "for breakfast" → South Indian. A `mealFor` IST tests | Weather needs an external API (not used: no new services or keys) |

None of the bonus work is live yet. The brief scores bonus items only "working live".

## Evaluation checklist (pp. 3–4)

| Area (points) | What is checked | Where it is covered | Status |
|---|---|---|---|
| Auth and data model (10) | Secure auth, per-user isolation, clean schema | M1, C4; [ARCHITECTURE.md](../ARCHITECTURE.md) §3 | Local pass; see M1 gaps |
| Commerce API (15) | Filters and ETA, lifecycle, closed restaurants | M2 | Local pass |
| MCP server (20) | Schemas, auth, confirmation flow, real client | M3, C1–C4 | Local pass; Inspector UI, Desktop and Cursor untested |
| Agent quality (20) | Multi-turn edits, clarifying questions, confirmation | M4; [conversation-recovery.md](conversation-recovery.md) | Local pass with the rule planner |
| Guardrails (15) | Hidden allergen, diet, budget and injection traps | M5 | Local pass; hidden tests unknown (U) |
| Evals (10) | Reproducible script, honest numbers | M6; README "Intent evaluation" | Local pass |
| Engineering (10) | Deployment, README, ARCHITECTURE.md, code quality, tests | README, ARCHITECTURE.md, the test suites | R34 not deployed (X) |
| Bonus (up to 30) | Any bonus, working live | X1–X4 | Hinglish and time of day are local only |

**Hidden tests** (15 ordering tasks over MCP with allergen, budget and injection traps) cannot be run here. The closest proxies are the MCP probe (26/26) and the 40-intent eval (0 violations).

**Walkthrough topics** (non-code; the owner prepares these):
- why the confirmation id lives in code: [ARCHITECTURE.md](../ARCHITECTURE.md), M3d;
- how the agent decides to ask or act: [conversation-recovery.md](conversation-recovery.md) §3;
- one eval failure and what changed: README, intent 1 and intent 5, and the runner labelling fix.

## Submission and pre-submit checklist (pp. 4–5)

| Item | Type | Status |
|---|---|---|
| Public repo link; repo created after 21 Dec | Ext | Exists. R33 and R34 not pushed (owner action) |
| Working live link that stays up until 31 Jan and works without the owner | Ext | Live runs R32. Uptime and plan limits not checked (U) |
| Three-line description (≤ 600 characters) | Ext | Owner writes it |
| Affirmation: public, README.md and ARCHITECTURE.md present, built and understood by the entrant | Ext | Files present. The affirmation is the owner's |
| Commits across the five days; no secrets in the repo or its history | Ext | Not checked in R34 (the workspace is not a git checkout). `.env.local` holds keys and must stay untracked (U) |
| Live link works in an incognito window | Ext | Not checked in R34 (U) |
| README: setup, `.env.example`, test logins, feature status, AI usage log | Req | Present; R34 status and eval numbers updated |
| ARCHITECTURE.md: diagram, data model, trade-offs | Req | Present (Mermaid diagram §1, data model §3, trade-offs §5). Not updated for R34's `replace_dish_id` |
| Required endpoints and tool names kept exactly | Req | Pass (C1, C3, C4) |

## Defects found and fixed during R34 testing

| Found by | Defect | Fix | Regression test |
|---|---|---|---|
| Live leads, reproduced locally | Unrelated words set a sticky hold that blocked budget, quantity, filters, swap, tracking and last order | Questions are no longer holds; the risk pattern is narrowed; read-only handlers run before the gates | `tests/agent/r34Recovery.test.ts` |
| Eval report | "fake transport" label on the local stack; "0 in 0 intents"; 40 cleanup problems | `kind:'local-stack'`; denominators; cleanup cancels the order and empties the cart | `tests/eval/runner.node.test.ts` |
| Eval report (final pass) | The violations line printed a stray `{}` | Kinds are printed only when there are violations | Runner tests |
| Browser (M1 isolation) | Tracking another user's order id replied "declined … review your cart and restrictions" | NOT_FOUND → "I can't find order … on your account" (no existence leak) | r34Recovery "lookup miss" |
| Browser (bonus) | "mujhe paneer chahiye 300 ke andar" searched for "mujhe paneer want" | The lexicon keeps a trailing qualifier | r34Recovery Hinglish cases |
| Parser check after the above | Hinglish negation ("pyaaz nahi chahiye", "bina pyaaz") didn't hold. Two forms were R34 regressions; one also failed in R33 | Negation → "no X" or "without X"; leftover "nahi", "bina" or "bagair" counts as a genuine signal | r34Recovery genuine-hold cases |
