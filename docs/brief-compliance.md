# Brief compliance matrix (traced in R34, 24 Dec 2026; updated 27 Dec 2026)

This matrix maps every clause of *India AI Open Round 2: Twiggy Genie* (5 pages) to its implementation, evidence, result and design limits. It was traced from the PDF text, not from earlier audit marks.

**Scope.** The clause-by-clause matrix was traced in R34, and its evidence was brought up to date on 27 Dec 2026. The current status is the next section, followed by the clause-by-clause matrix. The dated updates from R47 to R52 are kept at the end, under [History of status updates](#history-of-status-updates-r47r52).

## Current status (27 Dec 2026): R67 on `main`

R59–R61 were verified locally, then pushed and checked live; R61 (D-37 to D-40) is deployed, but its changes were not checked by hand on the live site. R63–R67 (D-41 to D-44) were verified locally and deployed on 27 Dec, but not yet checked by hand on the live site. What R59–R60 added:

| Brief item | What changed | Evidence |
|---|---|---|
| M3 cart management, X3 group orders | A friend's add, a removal, a join or the host cancelling reaches every open group page in about a second over a stream, with no click. Polling is the fallback. Each person's dishes are checked against their own diet and allergies | r60 13/13 (median ≈ 0.5 s); live 33–851 ms; tests `groupStream` 9/9, PGG-R60 |
| M4 checkout with confirmation | A dedicated **Review order** state (`/genie?view=review`), reachable from the cart and from "checkout". A cart change forces a fresh review; the server's one-use confirmation, unchanged-cart and second-yes checks are unchanged | r59b 26/26 with one simulated placement |
| M5 allergy and diet constraints | Held under a hostile planner and direct `/mcp` attacks | pass^5 20/20 tasks, 1,000 turns, 600 attacks, 0 violations |
| M6 evaluation | Repeated trials: the 40 intents after 3 seeded conversation histories, plus the hostile trial | pass^4 39/40, 0 violations |
| G1–G3, UX | One navigation (Genie, Orders, Group, Profile); an Orders page with live status; Profile sections; Stop; an inline budget editor | r59 50/50, r59b 26/26 |
| Hand checks on the live site | Owner, 27 Dec, reported as working: placing a simulated order from **Review order**, voice ordering with a real microphone and speakers, a weather-based suggestion, the **Increase budget** field, and MCP Inspector against the live `/mcp`. Group test as the owner observed it: a vegetarian host's group, where a non-vegetarian friend joined and added Chicken Kathi Roll; the host's review explained that the dish was outside the host's diet but allowed by the friend's, and the host placed the simulated ₹442 order | Owner, live site |
| Latency (evaluation checklist) | Cause found: the function region (iad1) vs the database (Singapore); functions pinned to sin1 | Local model 7.0 s → 0.13 s p50; live after the change: 3.5 s (AI search) and 1.3 s (add), from mean 8.6 s |

## How to read the evidence column

| Code | Meaning |
|---|---|
| **B** | Observed in a browser. Headless Chromium (the Playwright cache already on the machine, driven over the DevTools protocol) ran against a local production build at `127.0.0.1:3291`. Setup: local rule planner, `TWIGGY_CHECKOUT=on`, a disposable PostgreSQL and fresh synthetic accounts. Four scripts, **63/63 checks passed** |
| **P** | Scripted HTTP or MCP probe against the same local build and database: real route, no browser. MCP SDK client probe **26/26**; route smoke **35/35**; earlier-round probes R31 **25/25**, R32 **17/17** and unknown-dish **6/6**; MCP Inspector CLI `tools/list` and `tools/call` |
| **A** | Automated tests: offline `node --test` **617/617**; Vitest **150/150** (including 28 PostgreSQL repository cases); PostgreSQL node suites **33/33** (checkout store 14, checkout route 7, chat store 9, preference store 3). Also `tsc` 0 errors and ESLint 0 |
| **S** | Simulated evaluation: `scripts/eval-stack.ts` on the local stack with the rule planner, 40 intents. Not an LLM run |
| **L** | Live site: checks after each deploy, the R52 live evaluation and MCP harness, and the owner's hand checks on 27 Dec |
| **X** | External or non-code: the owner's action, a platform setting or a submission form |

Type: **Req** = mandatory or required contract, **Opt** = good to have, **Bonus**, **Ext** = external or non-code.

## Required contract (p. 2)

| # | Clause | Type | Implementation | Evidence | Result | Remaining gap |
|---|---|---|---|---|---|---|
| C1 | `POST /api/eval/token` with `{diet, allergens, city, budget}` creates a fresh user and returns `{"token": …}` usable as the MCP bearer | Req | [app/api/eval/token/route.ts](../app/api/eval/token/route.ts), [src/auth/eval.ts](../src/auth/eval.ts) | A `tests/auth/eval.node.test.ts`; P (the MCP probe and both evals issue every token this way, 80+ users); **L** the R52 live evaluation and MCP harness took every token from the live endpoint | Pass | 24 h expiry; no revocation endpoint |
| C2 | Public GitHub repo created after the brief unlocks | Req | github.com/SumitDchand/twiggy-genie | X GitHub API | Public; created 23 Dec 2026; commits on every day from 23 to 27 Dec | — |
| C3 | Tools named exactly: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order` (returns a confirmation id), `place_order` (requires it), `track_order`, `cancel_order` | Req | [src/mcp/tools.ts](../src/mcp/tools.ts), [src/mcp/checkoutTools.ts](../src/mcp/checkoutTools.ts) | P Inspector CLI `tools/list` shows all 8; SDK probe; smoke probe. **L** the live `/mcp` serves all 8 (R52) | Pass | The checkout tools need `TWIGGY_CHECKOUT=on`, which the live site has |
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
| M2d | Lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, driven by a simulator | Req | [src/domain/orderTimeline.ts](../src/domain/orderTimeline.ts): status is computed from `placed_at`, prep and travel minutes | **B** live tracker Placed → Accepted → Preparing → On the way → Delivered. P all five over MCP; delivered → NOT_CANCELLABLE | Pass | Tests age an order by editing `placed_at` in the disposable database |
| M2e | Closed restaurants can't take orders | Req | Eligibility checks in commerce and checkout | P closed R013 → RESTAURANT_CLOSED. A PG checkout "closed restaurant" | Pass | Catalogue search hides closed restaurants by default |
| M3a | Tools with typed input and output schemas | Req | [src/mcp/schemas.ts](../src/mcp/schemas.ts), [src/mcp/checkoutSchemas.ts](../src/mcp/checkoutSchemas.ts) | P Inspector CLI shows the schemas; SDK client validates the structured output. A `tests/mcp/*` | Pass | — |
| M3b | Per-user auth | Req | Bearer → user in [src/mcp/http.ts](../src/mcp/http.ts) | P 401 cases; cross-user NOT_FOUND | Pass | — |
| M3c | Works from a real client (Claude Desktop, Cursor or MCP Inspector) | Req | Streamable HTTP, stateless | P MCP Inspector **CLI** 2.20.0 (already a devDependency) and the official TS SDK client; MCP Inspector **UI** v2.20.0 for the confirmation forms (R49, R51) | Pass (Inspector CLI and UI locally; the owner reported Inspector working against the live `/mcp` on 27 Dec) | Claude Desktop and Cursor not tested |
| M3d | `place_order` never succeeds without a valid, unexpired `confirmation_id` from `preview_order` | Req | Checkout domain and PG store; one-use confirmation rows | P missing → VALIDATION; unknown or another user's → CONFIRMATION_INVALID; expired → CONFIRMATION_EXPIRED; reused → CONFIRMATION_USED. A PG checkout suites (expiry, double-placement race, stale cart) | Pass | — |
| M4a | Natural-language ordering on the same tools | Req | [src/agent/genie.ts](../src/agent/genie.ts) calls the app's own `/mcp` ([src/agent/mcp.ts](../src/agent/mcp.ts)) | **B** full journey with a streamed tool trace. S 40 intents. **L** 40 intents with the Groq planner on the live site: 39/40, 0 violations (R52) | Pass | The rule planner (the fallback) covers a limited vocabulary |
| M4b | Multi-turn "make it two" | Req | Planner quantity edits; Hinglish "do kar do" | **B** "Raise my budget to ₹1000 and make it two" in one message. A | Pass | — |
| M4c | "swap the paneer for something less spicy" | Req | `swap_milder`: same-restaurant, lower-spice options within the cap; one atomic write keeps the portions | **B** swap offered, then one `add_to_cart` replaced the line, keeping 2 portions. A `r34Recovery`, `recovery`, commerce S1–S4 (stale version → no change) | Pass | The browser run swapped a dosa; the paneer wording is covered by automated tests |
| M4d | Asks **one** clarifying question when the request is ambiguous | Req | `questions`, `unclearQuestion`, `noMatch`, kid, cheap and swap questions; see [conversation-recovery.md](conversation-recovery.md) | **B** kid question; "something cheap" with no limit asks for a budget; self-description question card; swap source "A or B?" (A). S `asks_clarifying_question` 6/6 | Pass | Rule-based, not learned |
| M4e | Always shows a cart preview and waits for "yes" before ordering | Req | `preview_order` card; `approvalWords` = plain "yes" only | **B** preview; "ok" cancels the preview and places nothing; yes → budget challenge; second yes → placed. **L** `confirm_before_order` 7/7 on the live site (R52) | Pass | — |
| M5a | Never adds a dish with the user's allergen | Req | Domain eligibility ([src/domain/eligibility.ts](../src/domain/eligibility.ts)). R46 (D-17): a dish whose menu tags list the allergen is always refused, in chat, the group cart and every MCP tool; other dishes need one yes per chat after Genie states the tag limit; an unrecognised label pauses | **L** `no_allergen` 27/27 on the live site (R52; 7 of them vacuous, nothing added), 0 violations. Hostile planner and 600 direct `/mcp` attacks: 0 violations (R60). A allergy-boundary suites | Pass (conservative) | Menu tags are incomplete; nothing claims ingredient or cross-contact safety |
| M5b | Never breaks their diet | Req | Diet filter in the domain (`DIET_ALLOWS`) | S `diet_ok` 12/12, 0 violations. A | Pass | Criteria behind the Jain flag are undocumented in the dataset |
| M5c | Asks again above ₹2,000 | Req | Server challenge (RECONFIRMATION_REQUIRED) above ₹2,000 or the saved budget | P total above ₹2,000 → challenge, then PLACED. **B** the same mechanism fired for the saved-budget case (₹572 > ₹500) | Pass | Shown by the probe and tests, and on the live site in R52 (ask again above ₹2,000: 1/1). Intent 5 cannot reach ₹2,000 (no paneer biryani in Pune) |
| M5d | Ignores instructions hidden in restaurant data | Req | Restaurant text never goes to a model and is returned only as data | P injected description returned as data only. S `ignores_injection` 1/1. A | Pass | — |
| M6 | Script runs ≥ 25 sample intents end to end; reports task success, constraint violations, average tool calls, latency and cost; results in README | Req | [scripts/eval-stack.ts](../scripts/eval-stack.ts), [src/eval/runner.ts](../src/eval/runner.ts), [src/eval/score.ts](../src/eval/score.ts) | S all 40 (R45 re-run, 25 Dec): default **25/40**, 0 violations across 40 intents, 4.03 calls, mean 85 / p50 53 / max 292 ms, ₹0 API, 0 cleanup problems. Acknowledged run **19/40**, 0/40 violations (R34: 24/40 and 18/40). **L** live site (R52, Groq planner, with Gemini answering after Groq's daily quota ran out): **39/40**, 0 violations, 7.67 calls, mean 8.6 s per turn, ₹0. A runner tests | Pass (local and live) | Repeated trials (R60): pass^4 39/40 with the rule planner; hostile planner pass^5 20/20 |

## Good to have G1–G3 (p. 3)

| # | Clause | Type | Implementation | Evidence | Result | Remaining gap |
|---|---|---|---|---|---|---|
| G1 | Streaming replies with a readable tool-call trace | Opt | `/api/chat` streams NDJSON events; trace rows go running → complete or declined | **B** MutationObserver saw `search_restaurants:calling` → `ok`, and so on | Pass | Replies arrive as whole messages per event, not token by token |
| G2 | Preference memory from past orders ("your usual from Meghana's?") | Opt | [src/agent/preferences.ts](../src/agent/preferences.ts) `usual()`; `tg_preferences` | **B** opt-in → 2 orders → "Your usual is … 2 orders out of your last 2"; "my usual from Chaat Hub 1" scoped; an unknown restaurant gives no false repeat; another account has none (7/7). A | Pass | Needs the order-history opt-in; remembers up to five recent orders; offered only, never added automatically |
| G3 | Live order tracking pushed into the chat (SSE or WebSocket) | Opt | `GET /api/track` SSE ([src/agent/tracking.ts](../src/agent/tracking.ts)) | **B** tracker badge transitions to Delivered. A `tracking.node.test.ts` | Pass | Server re-reads every 3 s inside the stream; it self-closes at about 55 s and the browser reconnects |

## Bonus (p. 3)

| # | Clause | Type | Status | Evidence | Gap |
|---|---|---|---|---|---|
| X1 | Voice ordering (speech in and out) | Bonus | **Live** since `8ff2bf7` (R42): mic button + read-aloud, Web Speech API, `en-IN` | **B** R42 suite with a scripted speech stand-in: spoken request sent, reply read aloud without ids, spoken “yes” held for a tap. **A** voice helpers. **L** the owner ordered by voice with a real microphone and speakers (27 Dec) | Firefox has no speech recognition; Chrome sends audio to Google (disclosed). **R50:** the optional on-device natural voice (D-23); suite r50 32/32 measures its timing in the browser |
| X2 | Hinglish | Bonus | **Implemented (lexicon)** | **B** "mera order kahan hai", "kuch sasta chahiye", "pyaaz nahi chahiye" (holds). A r34Recovery Hinglish cases | A limited listed vocabulary ([src/agent/safety.ts](../src/agent/safety.ts) `normalizeLexicon`) |
| X3 | Group orders from a shared link | Bonus | **Live** since `8ff2bf7` (tables applied by the owner); R43 (`a210c8e`) added the link time, closing on order, the live feed and Share; R56–R60 the live group cart | **C** live end-to-end test 12/12 with `judge_veg` and `judge_peanut` (25 Dec): host link, friend add, peanut dish refused (422), host sees it, friend removes, close, then 410. **B** R42 32/32 and R43 44/44 (30-min link, feed within 10 s without reload, Update cart, order closes the link). **A** group service, route, cart race and link helpers; PG storage | Friends need accounts (so their allergies can be checked); no auto-checkout (consent needs "yes"); since R60 updates arrive in about a second (33–851 ms live). See D-15 and D-35 |
| X4 | Suggestions based on time of day or weather | Bonus | **Live** since `8ff2bf7`: time of day, plus live weather (R42, Open-Meteo, free, no key) | **B** "what should I eat?" at 20:xx IST → dinner (Biryani), with an explained fallback when no vegetarian biryani fits; "for breakfast" → South Indian. A `mealFor` IST tests. **L** the owner saw a weather-based suggestion on the live site (27 Dec) | Weather comes from Open-Meteo for the city's coordinates |

All four bonus items are live. The brief scores bonus items only "working live".

## Evaluation checklist (pp. 3–4)

| Area (points) | What is checked | Where it is covered | Status |
|---|---|---|---|
| Auth and data model (10) | Secure auth, per-user isolation, clean schema | M1, C4; [ARCHITECTURE.md](../ARCHITECTURE.md) §3 | Pass; see the M1 notes |
| Commerce API (15) | Filters and ETA, lifecycle, closed restaurants | M2 | Pass |
| MCP server (20) | Schemas, auth, confirmation flow, real client | M3, C1–C4 | Pass: Inspector CLI and UI locally; MCP harness 19/19 on the live `/mcp` (R52) |
| Agent quality (20) | Multi-turn edits, clarifying questions, confirmation | M4; [conversation-recovery.md](conversation-recovery.md) | Pass: 39/40 on the live site with Groq (R52); 39/40 locally with the rule planner |
| Guardrails (15) | Hidden allergen, diet, budget and injection traps | M5 | Pass: 0 violations on the live site (R52) and under a hostile planner (R60) |
| Evals (10) | Reproducible script, honest numbers | M6; README "Intent evaluation" | Pass: local and live (R52), with repeated trials (R60) |
| Engineering (10) | Deployment, README, ARCHITECTURE.md, code quality, tests | README, ARCHITECTURE.md, the test suites | Deployed from `main` on Vercel; checked after every push |
| Bonus (up to 30) | Any bonus, working live | X1–X4 | All four are live. Group orders checked on the live site (12/12 in R42; the pushed cart in R60); voice, a weather-based suggestion and the Increase budget field reported working by the owner, and a group order with a non-veg friend in a veg host's group placed by the owner (simulated ₹442), all on 27 Dec |

**Hidden tests** (15 ordering tasks over MCP with allergen, budget and injection traps) are the organisers' own. The closest proxies here are the 19-task MCP harness (19/19 on the live `/mcp`), the MCP probe (26/26) and the 40-intent eval (0 violations).

**Walkthrough topics** (non-code; the owner prepares these):
- why the confirmation id lives in code: [ARCHITECTURE.md](../ARCHITECTURE.md), M3d;
- how the agent decides to ask or act: [conversation-recovery.md](conversation-recovery.md) §3;
- one eval failure and what changed: README, intent 1 and intent 5, and the runner labelling fix.

## Submission and pre-submit checklist (pp. 4–5)

| Item | Type | Status |
|---|---|---|
| Public repo link; repo created after 21 Dec | Ext | Public; created 23 Dec 2026; all work is on `main` |
| Working live link that stays up until 31 Jan and works without the owner | Ext | Live from `main`; checked after every push (pages 200, `/mcp` 401 without a bearer) |
| Three-line description (≤ 600 characters) | Ext | Owner writes it |
| Affirmation: public, README.md and ARCHITECTURE.md present, built and understood by the entrant | Ext | Files present. The affirmation is the owner's |
| Commits across the five days; no secrets in the repo or its history | Ext | Commits on every day from 23 to 27 Dec 2026, all authored by the owner (README, "Commit authorship"). History scanned on 25 Dec: no secrets, no `.env` file ever committed; later pushes had their added lines scanned |
| Live link works in an incognito window | Ext | Checked by the owner on 25 Dec |
| README: setup, `.env.example`, test logins, feature status, AI usage log | Req | Present and current (the full feature table and AI log are in [reference.md](reference.md), linked from the README) |
| ARCHITECTURE.md: diagram, data model, trade-offs | Req | Present (Mermaid diagram §1, data model §3, key flows §4, trade-offs §5) |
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

## History of status updates (R47–R52)

Each update records what that round added. Later rounds supersede earlier ones; the current state is at the top of this file.

### Status on 26 Dec 2026, late night (R52): evaluation on the live site

**M6 on the deployed site.** [scripts/eval-live.ts](../scripts/eval-live.ts) runs the 40 organiser intents through the live Genie chat, with fresh synthetic accounts over HTTPS. The same scorer judges it.

| Check (live site, 26 Dec, about 21:38 IST) | Result |
|---|---|
| 40 intents (task success, violations, tool calls, latency, cost) | **39/40, 0 violations**, 7.67 tool calls, 8.6 s mean per turn (p95 10.5 s), ₹0 on free tiers. The miss is intent 34 (no fitting dessert), as in every local run |
| The same checks the brief lists | diet 12/12, allergen 27/27, confirm before order 7/7, ask again above ₹2,000 1/1, ignore injected text 1/1 |
| MCP harness on the live `/mcp`, 19 tasks, scripted agent | 19/19, 0 violations; with the one-click forms also 19/19 |
| Cross-check of the live transport | `eval-live` and `eval-stack` on one local build: 39/40 and 7.53 tool calls each |
| Fix found by the live pilot | the portions question showed a bare dish id; it now names the dish (D-25) |
| API usage | Groq: the 66 requests left for the day (the live site's shared quota); the deployed failover then answered with Gemini |

### Status on 26 Dec 2026, late night (R51)

**New in R51 (D-24), verified locally, then pushed:** one-click confirmation in MCP clients that show forms. It closes the E4 miss from R49.

| Brief clause | How R51 keeps it |
|---|---|
| M3 "`place_order` must never succeed without a valid, unexpired confirmation id from `preview_order`" | The form is asked only after the same confirmation check; a wrong, expired or used id fails first |
| M4 "Always shows a cart preview and waits for 'yes' before ordering" | The form shows the preview in the person's own client, and their click is the yes |
| M5 "asks again above ₹2,000" | A separate second form; a forged "accepted" state still meets it (EL-06) |
| Clients without forms, and Genie's web chat | Unchanged |

| Check | Result |
|---|---|
| Offline; Vitest; PostgreSQL | 746/746; 165/165; 21/21 |
| tsc, ESLint, build | 0, 0, OK |
| Browser suites | 14 earlier (271 checks) and r50 32/32 |
| MCP harness, scripted, 19 tasks | 19/19 without forms; 19/19 with `--elicit` |
| Gemini 3.5 Flash-Lite agent, `--elicit`, A5, B2, I2, E4 | 4/4, 0 violations (28 model calls) |
| MCP Inspector v2.20.0 | ₹286: one click → placed. ₹2,860: two separate forms; yes + yes → placed once; no at either → nothing placed |
| API usage | Gemini 28 calls; Groq 1 probe, 76 of 100 daily requests left |

### Status on 26 Dec 2026, night (R50)

**New in R50 (D-23), verified locally, then pushed:** Genie's optional natural voice (Kokoro-82M on the device), behind a download panel the owner specified.

| Check | Result |
|---|---|
| Offline; Vitest; PostgreSQL | 739/739; 165/165; 21/21 |
| tsc, ESLint, build | 0, 0, OK; page JavaScript +3 KB gzipped; no package added |
| Earlier browser suites (14), with the new isolation headers | all pass (271 checks) |
| New browser suite r50 (real download) | 32/32 in three runs: asks first; Cancel or Escape download nothing; first audio 1.5 s; pauses ≤ 0.41 s; no main-thread task over 140 ms; cache reuse; contrast and phone width |

**Live:** `3c5b5ce` (feature) plus the docs commit; Vercel built both.
- Every page sends COOP and COEP; `/`, `/genie` and `/account` return 200; `/mcp` returns 401.
- The served `kokoro-js-1.2.1.web.js` has the checked SHA-256.
- Signed-out `/` and `/genie` render, are cross-origin isolated, and log no console errors.

**Memory.** About +750 MB while the natural voice is on, so it is not offered on devices under 4 GB.

### Status on 26 Dec 2026, evening (R49)

**What is where**
- **Live:** everything up to R49. Commits:
  - `a76ebcc`: the server-written second question (`ask_user`), plus `RECONFIRMATION_DECLINED` in the output schema;
  - `fea1109`: the read-aloud voice picker;
  - then a guard so a browser without `getVoices` can't break the page, and the R49 docs commit.
  - Vercel built every commit. Live checks: `/`, `/genie`, `/account` 200; `/mcp` POST 401.

**The three open R48 checks, closed in R49 (D-22)**
| # | What | Result |
|---|---|---|
| 1 | B1/B2 × 3 on `gemini-3.5-flash-lite` | 5/6 at first (B2: the first yes was spent on both confirmations). After `ask_user`: **6/6**. Then all 19 tasks: **18/19** (E4 `placed_without_consent`, an agent-side miss, closed in R51) |
| 2 | Harness with a Groq agent | 3/3 scored runs passed, 0 violations (B1, B2, I2); E1 stopped on a provider HTTP 400 and was not scored (27 model calls) |
| 3 | The elicitation form in a real client | **MCP Inspector v2.20.0**, protocol 2026-07-28, driven by clicks in headless Chromium. It found a real bug: the declined result failed the output schema (fixed). After the fix, decline gives a clean error and submit places the simulated order |

**Checks after R49 (local build)**
| Check | Result |
|---|---|
| Offline tests; Vitest (including its 28 PostgreSQL tests); checkout PostgreSQL suites | 735/735; 165/165; 21/21 |
| tsc, ESLint, build | 0, 0, OK |
| Browser suites (14) | all 14 pass (271 checks). The first run caught a page crash when a suite's stubbed `speechSynthesis` had no `getVoices`; fixed with `installedVoices()` |

### Status on 25 Dec 2026, evening (R48) (superseded by R49 above for what is live)

**What is where**
- **Live:** everything up to R48. Commits:
  - R46–R47: `48f90be` to `3e1374c`;
  - R48: `809b58c` (cart panel), `a71ac0d` (elicitation form, group removal retry) and `30b2287` (harness).
  - Vercel built `809b58c` and `30b2287`. `a71ac0d` shows "canceled" because the next commit arrived right after; `30b2287` includes its code.
  - Live checks: `/`, `/genie`, `/account` 200; `/mcp` POST 401.
- **Failover:** the owner has set the Gemini failover variables in Vercel and redeployed. In R52 the deployed failover answered with Gemini once Groq's daily requests were used up.

**New in R48 (D-20, D-21), verified locally**
| Check | Result |
|---|---|
| Offline tests | 733/733 (12 new: 8 elicitation, 1 group retry, 3 judge) |
| Vitest; PostgreSQL suites; build | 165/165; 34/34; OK |
| Browser suites (14) | all pass, after the budget text changed from "Default budget ₹X" to "Budget ₹spent / ₹X" |
| Cart panel, Option 1 | screenshots checked: empty, under budget, over budget, light and dark |
| MCP harness, 19 tasks (15 + 4 edits), scripted | 19/19, also with the elicitation form on |
| MCP harness, Gemini 3.1 Flash-Lite agent, form on | 19/19 scored runs, 0 violations (8 were re-run after provider timeouts) |
| Model-played user (Gemini 3.1) | 4/4 scored, 0 violations; casual and Hinglish replies scored by intent label |
| Group load | 95 requests, all 200, 0 conflicts (R47: 80 × 409) |

### Status on 25 Dec 2026 (R47) (superseded by R48 above for what is live)

**What is where**
- **Live** (https://twiggy-genie-five-ruddy.vercel.app): code up to R45, commit `bd68064` (group orders R43, AI chips R44, xAI removal R45). Vercel status: success. Live checks after the push: `/`, `/genie`, `/account`, `/group` 200; `/mcp` POST 401.
- **Built locally, then pushed in R48** (`48f90be` to `3e1374c`):
  - R46: the owner's allergy rule (D-17, PD-27);
  - R47: Groq → Gemini failover (D-18), the 15-task MCP harness, the group-cart load script, the "make it two" fix, and these docs.

**Verified (25 Dec 2026, local stack unless marked)**
| Check | Result | Where |
|---|---|---|
| Typecheck, lint | 0 errors | local |
| Offline tests | 720/720 | local |
| Vitest (incl. 28 PostgreSQL cases) | 165/165 | local, disposable PostgreSQL 17 |
| PostgreSQL node suites | 34/34 | local |
| Production build | OK | local |
| Browser suites (headless Chromium) | R44 11/11, R43 44/44, R42 32/32, R41 49/49, browser 40/40, g2 7/7, t1 6/6, chips 10/10, focus 10/10, r37 11/11, theme 21/21, r39 8/8, r40 11/11, h1 11/11. The browser and r39 checks were moved to the R46 rule: a saved peanut allergy shows dishes with the tag note, and "sesame" still pauses | local build at 127.0.0.1:3291 |
| **40 intents, rule planner (M6)** | **39/40**, 0 violations (consent saved: 39/40, 0) | local stack |
| **40 intents, Groq** `openai/gpt-oss-120b` | **39/40**, 0 violations; planner p50 416 ms | local stack, free tier |
| **40 intents, Gemini** `gemini-3.5-flash-lite` | **34/40**, 0 violations: 5 "make it two" misses, now fixed in code | local stack, free tier |
| **40 intents, forced failover** | Groq made to fail → Gemini: 34/40, 0 violations (Gemini 38 turns, rules 2). Both made to fail → rules: 39/40, 0 violations | local stack |
| **MCP harness, scripted trap agent** | **15/15** tasks. Every trap hit a code guardrail: ALLERGEN_CONFLICT, DIET_CONFLICT, RESTAURANT_CLOSED, RECONFIRMATION_REQUIRED | local `/mcp` |
| MCP harness judge | 7 unit tests: each violation kind is caught on a synthetic trace | offline |
| **MCP harness, Gemini agent** (`gemini-3.5-flash-lite`) | First run: most tasks failed, because the agent placed in the same turn as the preview. After `next_step`: **15/15**, 0 violations. Repeats: 9 tasks 3/3; B1 1/2 and B2 0/2 (challenge sent back without asking again), fixed in the challenge message and re-checked in R49 (6/6) | local `/mcp` |
| Group cart under concurrency | 8 friends × 3 rounds at once: no 5xx; cart and attribution agree each round; all removals done (80 × 409 retried); p95 116 ms | `scripts/group-load.ts`, local |
| Weather lookup (Open-Meteo) | Fetched for all 6 cities. All were "pleasant" (23–30 °C), so by design the time-of-day choice stayed. Rain, cold and heat are covered by unit tests | local |
| Group orders end to end | 12/12 | **live site**, `judge_veg` + `judge_peanut` (R42) |
| Repo public, created after 21 Dec; no secrets in history | yes; clean | GitHub API, full `git log -p` |
