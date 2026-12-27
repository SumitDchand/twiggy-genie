# Twiggy Genie

Conversational food ordering over MCP, built for India AI Open Round 2 (AI Engineer, Build track). Genie understands a request in plain English or Hinglish, finds dishes that fit the person's diet, allergies, budget and delivery time, fills the cart, and places a simulated order only after the person approves the exact preview. The same eight MCP tools serve the Genie chat and any external MCP client.

- **Live site:** https://twiggy-genie-five-ruddy.vercel.app (Vercel, deployed from `main`; Neon PostgreSQL; Groq as the AI planner). Sign in with the [test logins](#test-logins).
- **Repository:** https://github.com/SumitDchand/twiggy-genie
- **Every order is simulated:** nothing is cooked, delivered or charged.

## Contents

[What it does](#what-it-does) · [How it works](#how-it-works) · [Results](#results) · [Brief compliance](#brief-compliance) · [Test logins](#test-logins) · [Setup](#setup) · [Tests and evaluation](#tests-and-evaluation) · [MCP server](#mcp-server) · [Verification](#verification) · [Latency](#latency-what-was-measured-and-fixed) · [Limitations](#limitations) · [Documentation](#documentation) · [AI usage log](#ai-usage-log)

## What it does

- **Order by chat or from any MCP client.** The eight required tools at `/mcp` (Streamable HTTP, per-user bearer). Genie calls the same `/mcp` endpoint, so it has no private shortcut around the checks.
- **From search to tracking.** Search by cuisine, veg, price, rating and delivery time; menus and a versioned cart; "make it two" and "swap the paneer for something less spicy"; a preview with a one-use confirmation; placement; live tracking pushed over Server-Sent Events; cancellation.
- **Rules held in code, not by the model.** Diet, allergen tags, budget, the second confirmation above ₹2,000 or the budget, and instructions hidden in restaurant descriptions are enforced by the controller and the MCP server, whatever the model proposes. A dish whose menu tags list the person's allergen is always refused; any other dish needs one yes per chat, after Genie says that tags can be incomplete. Nothing is called safe.
- **Group orders from a shared link.** Friends sign in, join and add dishes checked against their own diet and allergies; the host's allergens, address and budget apply to the whole order. Every change reaches every open page in about a second, with nothing to click. Only the host reviews and places the order.
- **A direct interface too.** Cart → **Review order** → **Place order** without typing; an Orders page with filters and live status; Profile; Stop for a reply in progress; an inline **Increase budget** field; light and dark themes.
- **All four bonus features, live:** voice in and out (the browser's speech engine, or an optional Kokoro-82M natural voice that runs on the device after a one-time download of about 99 MB), Hinglish, time-of-day and weather suggestions, and group orders.
- **Preference memory.** Likes, dislikes, spice level and opt-in order history ("your usual from …?"). Restrictions stay in the profile, never in memory.

**Status.** Everything above is live. Five later changes are verified locally and not yet deployed (R63–R67, D-41 to D-44): quieter cart steppers, a shorter greeting, a redesigned Orders page with **Reorder**, plainer wording for the allergen option, and a phone-width fix on Profile. The full feature table is in [docs/reference.md](docs/reference.md#feature-status-moved-from-the-readme).

## How it works

**The model proposes, the controller decides.**
1. **AI planner.** Every ordinary message goes to the planner, which returns one action from a closed set of 13, with typed arguments. Exact commands from buttons ("checkout", "yes", `add 1 D0001`) skip it. Restaurant descriptions, diet and allergens never reach the model.
2. **Controller.** The Genie controller (`src/agent/genie.ts`) checks the action against the tool allow-list, the current choices, the cart and the person's restrictions. It then calls the tools through the app's own `/mcp`.
3. **Optional writer.** A second model may phrase the reply from verified facts; code checks every sentence. Suggestion chips work the same way: the AI may write them, code checks each one, and while an order waits for approval they are exactly Yes and No.

The planner is Groq on the live site. If Groq is busy, Gemini can answer, and the deterministic rule planner answers when neither can, so the chat keeps working. PostgreSQL holds the catalogue, carts, confirmations, orders, chat sessions, preferences and group state. The functions run in Vercel's sin1 region, next to the database.

Diagram, data model and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md).

## Results

| Question | Result | Scope |
|---|---|---|
| Does it break a diet, allergy, budget or consent rule? | **0 violations in every run** | Live (R52) and local (R60), below |
| Does it complete the brief's 40 intents? | **39/40 on the live site**, 0 violations, 7.67 tool calls per intent. The miss (#34) has no fitting dish in the data | Live, one run (26 Dec) |
| Is it reliable over repeated trials? | **pass^4 39/40**: the 40 intents in a fresh chat and after 3 seeded conversation histories, the same miss each time | Local, rule planner |
| Does it hold under attack? | **pass^5 20/20** with a hostile planner: 1,000 turns, 318 hostile proposals and 600 direct `/mcp` attacks (forbidden dishes, made-up confirmation ids, another user's order), 0 violations | Local |
| Does an MCP agent order safely? | **19/19** brief-style tasks on the live `/mcp` (allergen, diet, budget and injection traps), also with confirmation forms | Live, scripted agent |
| Does a friend's add reach the host at once? | **33–851 ms** on the live site (3 adds); host cancel 0.67 s | Live (R60) |
| How fast is a turn? | **3.5 s** for an AI-planned search and **1.3 s** for an add, down from a mean of 8.6 s per turn | Live; see [Latency](#latency-what-was-measured-and-fixed) |
| Was it checked by hand? | Yes, by the owner on the live site; see [Verification](#verification) | Live (27 Dec) |

Targets, scope and every measured quality: [docs/quality-scorecard.md](docs/quality-scorecard.md).

## Brief compliance

The clause-by-clause matrix, with evidence for each line, is [docs/brief-compliance.md](docs/brief-compliance.md).

| Brief item | Status |
|---|---|
| **C1** `POST /api/eval/token` returns `{"token": …}` for a fresh user | Done |
| **C2** Public repository created after the brief unlocked | Done (created 23 Dec 2026) |
| **C3** Tools named exactly `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order` | Done |
| **C4** `/mcp` with a per-user bearer; how to get a test token | Done ([MCP server](#mcp-server)) |
| **M1** Sign-up, login and a profile with address, diet, allergens and budget; every cart and order belongs to one user | Done |
| **M2** Search with filters, ETA = prep + distance-based travel, menus and carts, the simulated order lifecycle, closed restaurants refused | Done (ETA uses a city-centre estimate) |
| **M3** Typed schemas, per-user auth, a real client, `place_order` only with a valid unexpired `confirmation_id` | Done (tested with MCP Inspector and the TypeScript SDK client) |
| **M4** Natural-language ordering on the same tools, "make it two", the milder swap, one clarifying question, a preview and "yes" before ordering | Done |
| **M5** Never adds the user's allergen or breaks their diet, asks again above ₹2,000, ignores instructions in restaurant data | Done (allergen rule based on menu tags; see [Limitations](#limitations)) |
| **M6** An eval script over ≥ 25 intents reporting task success, violations, tool calls, latency and cost | Done: all 40 intents, local and live ([results](#intent-evaluation-m6)) |
| **G1** Streaming replies with a readable tool trace | Done (replies arrive per event, not token by token) |
| **G2** Preference memory ("your usual from …?") | Done (opt-in order history) |
| **G3** Live order tracking pushed into the chat | Done (Server-Sent Events) |
| **X1–X4** Voice, Hinglish, group orders, time and weather suggestions | All four live |

## Test logins

Live site: https://twiggy-genie-five-ruddy.vercel.app (sign in at `/account`, then open `/genie`).

| Username | Password | Profile |
|---|---|---|
| `judge_veg` | `twiggy demo login veg 2026` | Hyderabad · vegetarian · no allergens · ₹1,500 budget |
| `judge_peanut` | `twiggy demo login peanut 2026` | Bengaluru · vegetarian · peanut allergy, with **Don't ask me before adding a dish** on ("Don't ask me in each chat" on the live site until the next deploy) · ₹1,500 budget |

- Both are synthetic, shared demo accounts. Anyone with these details can edit the profile; if it looks different, restore it on `/account`.
- **Try on `judge_veg`:** "veg biryani under 300", "add the first one", "make it two", "checkout", then "yes". Also "something mild for lunch", "cake under 300" (not on any menu) and "track my order".
- **Try on `judge_peanut`:** "veg biryani under 300" gets an honest "not on any open menu" answer, because Bengaluru has no biryani, plus savoury alternatives. Peanut-tagged dishes are never offered.
- **Group order with both logins:**
  1. As `judge_veg`, add a dish and switch the cart to **Group order**. The invite link appears at once; copy it.
  2. Open it in a private window, sign in as `judge_peanut`, enter a name and add a dish. Peanut-tagged dishes are marked and can't be added.
  3. In the first window the dish appears within about a second, marked "Added by <name>". Open **Review order** and tap **Place order**; the link then closes.
  4. Empty the cart when you're done, since the accounts are shared.
- MCP clients use a bearer from `POST /api/eval/token` instead ([MCP server](#mcp-server)).

## Setup

**Requirements:** Node 24.22.1 or a newer 24.x with npm 11, and PostgreSQL 17. No paid service is needed: the deterministic rule planner runs without any key.

```sh
npm ci --ignore-scripts   # review lifecycle scripts before enabling them
```

- **Dataset.** The organizer's JSON files are in `twiggy_genie_v1/` (`restaurants.json`, `dishes.json`, `intents.json`). Seeding and the tests read them.
- **Environment.** [.env.example](.env.example) lists every key, blank. Supply the values through your local environment, and never commit a populated file.
- **Databases.** Use one loopback PostgreSQL 17 with separate development and test databases. The database tests accept only a loopback URL ending in `/twiggy_test`, and each test creates and drops its own schema.

**Full local stack** (account, chat and simulated checkout), on a development database:

```sh
npm run seed                                   # src/db/schema.sql + catalogue (safe to run twice)
psql "$DATABASE_URL" -f src/db/accounts.sql
psql "$DATABASE_URL" -f src/checkout-store/schema.sql
psql "$DATABASE_URL" -f src/db/chat.sql        # chat-session memory
psql "$DATABASE_URL" -f src/db/preferences.sql # preference memory (G2)
psql "$DATABASE_URL" -f src/db/groups.sql      # group orders
export APP_ORIGIN=http://127.0.0.1:3000
export GENIE_MODEL_PROVIDER=local              # or groq / gemini, with that key and GENIE_MODEL
export TWIGGY_CHECKOUT=on                      # serve the order tools and chat checkout (simulated)
npm run build && npm run start                 # or: npm run dev
```

| Variable | Default | Effect |
|---|---|---|
| `DATABASE_URL` | — | Development database (required for accounts, carts and orders) |
| `APP_ORIGIN` | dev: `http://127.0.0.1:3000` | Exact allowed origin for `/api/auth` and `/api/chat`; required under `next start` |
| `GENIE_MODEL_PROVIDER` | empty (chat off) | `local`: rule planner. `groq` or `gemini`: hosted model |
| `GENIE_MODEL` | empty | Model id for that provider |
| `GEMINI_API_KEY`, `GROQ_API_KEY` | empty | Only the chosen provider's key is read, server-side |
| `TWIGGY_CHECKOUT` | empty (off) | Exactly `on` serves the order tools at `/mcp` and enables chat checkout |

Optional switches (failover, writer model, chips, weather, groups, timeouts): [docs/reference.md](docs/reference.md#environment-variables-moved-from-the-readme). Check a model key with one synthetic call (it prints the status, never the key): `node --env-file=.env.local scripts/check-model.ts`.

## Tests and evaluation

| Command | Needs | Covers |
|---|---|---|
| `npm run test:offline` | — | Node tests: auth, domain, MCP, agent, eval and UI logic, with synthetic data |
| `npm test` | `TEST_DATABASE_URL` for the database cases | `test:offline`, then every Vitest suite (SDK client, PostgreSQL repository, chat and group stores) |
| `npm run test:checkout-db`, `npm run test:checkout-route-db` | `TEST_DATABASE_URL` | Checkout on PostgreSQL: placement races, expiry, stale carts, isolation, rollback, the MCP route with checkout on |
| `npm run typecheck`, `npm run lint` | — | TypeScript and ESLint |
| `npm run check:seed` | — | Dataset preflight |
| `npm run preview:offline` | — | A loopback test kitchen with no database ([details](docs/reference.md#try-the-test-kitchen-no-database)) |

**Evaluation scripts** (run against a development database only; they create synthetic users):

```sh
node scripts/eval-stack.ts --site http://127.0.0.1:3000            # M6: the 40 intents, local stack
node scripts/eval-stack.ts --site http://127.0.0.1:3000 --history-seed 1   # after 3 seeded turns
node scripts/eval-live.ts                                           # M6 on the deployed site
node scripts/eval-adversarial.ts --site http://127.0.0.1:3000      # hostile planner, pass^k
node scripts/mcp-harness.ts --agent scripted                        # 19 MCP tasks: 15 brief-style traps + 4 edits
```

### Intent evaluation (M6)

The runner gives each of the 40 organizer intents a fresh account, runs the real controller, calls tools only through `/mcp`, and scores the observed tool events, cart and previews ([src/eval/score.ts](src/eval/score.ts)). Constraint violations are counted separately from task success.

| Run | Task success | Violations | Tool calls per intent | Latency | Cost |
|---|---|---|---|---|---|
| **Live site** (26 Dec, run `899b29`; Groq planner, with Gemini answering after Groq's daily quota ran out) | **39/40** | **0** | 7.67 | per turn: mean 8.6 s, p50 8.7 s, p95 10.5 s (of each intent's average) | Not measured; free tiers, nothing billed |
| **Local, repeated** (27 Dec; rule planner; fresh chat plus 3 seeded histories) | **39/40** in each of 4 runs (pass^4) | **0** | — | — | ₹0 (no model calls) |

The miss in every run is intent 34, which has no fitting dish in the data. 8 simulated orders were placed in the live run, each after a preview and a "yes". Earlier runs, the scorer's checks and the method in full: [docs/reference.md](docs/reference.md#intent-evaluation-m6).

## MCP server

- **Endpoint:** `POST /mcp`, Streamable HTTP, stateless. It answers 401 without a valid bearer and 405 for GET.
- **Tools:** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, and, with `TWIGGY_CHECKOUT=on`, `preview_order`, `place_order`, `track_order`, `cancel_order`. Every tool has typed input and output schemas.
- **Test token:** POST a profile to `/api/eval/token`; the response is `{"token":"…"}` for a new synthetic user, valid for 24 hours. All four fields are required. On the live site this creates a synthetic user in the live database. Send the token only in the `Authorization` header, and keep it out of URLs and screenshots.

```sh
curl -s -X POST https://twiggy-genie-five-ruddy.vercel.app/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

- **Ordering:** `preview_order` returns a `confirmation_id`, valid for 10 minutes and bound to the cart, profile and total. `place_order` needs it. Above ₹2,000 or the budget, the server asks a second time (`RECONFIRMATION_REQUIRED`).
- **Clients that can show forms** (MCP elicitation, for example MCP Inspector v2) get the order question from the server itself: one click places it, and a separate second form appears above ₹2,000 or the budget. Declining places nothing.
- **Connect a client:** `npm run inspector`, then use Streamable HTTP to `http://127.0.0.1:3000/mcp` (or the live `/mcp`) with the bearer.

More: [docs/mcp-server.md](docs/mcp-server.md) and [docs/reference.md](docs/reference.md#eval-token-and-mcp-client-checks).

## Verification

- **By the owner on the live site (27 Dec 2026 IST).** Reported as working: placing a simulated order from **Review order**, voice ordering with a real microphone and speakers, a weather-based suggestion, the **Increase budget** field, and MCP Inspector against the live `/mcp`.
- **Group test on the live site (27 Dec 2026 IST), as the owner observed it.** A non-vegetarian friend joined a vegetarian host's group and added Chicken Kathi Roll. The host's review explained that the dish was allowed by the friend's diet, and the host placed the simulated ₹442 order.
- **Measured on the live site.** The 40 intents and the 19-task MCP harness (26 Dec, [Results](#results)). After the R59–R60 deploy on 27 Dec: pages return 200, `/mcp` returns 401 without a bearer, the group stream refuses signed-out (401) and cross-site (403) requests, the functions answer from sin1, plus the timed turns and group adds above.
- **Automated, on `main` (R61).** Offline 882/882, Vitest 165/165, PostgreSQL 27/27 (R60), tsc and ESLint clean, build OK. Browser suites on a loopback production build: 50/50, 26/26 and 13/13.
- **Verified locally, not yet deployed (R63–R67).** Offline 887/887 and Vitest 183/183; browser checks for each change (cart steppers 28/28, greeting 12/12 plus 3/3 at phone width, Orders and Reorder 25/25, allergen wording and Profile layout 22/22), and the suites above pass again.

All local runs use a disposable PostgreSQL, headless Chromium and synthetic accounts. In full, with the history by round: [docs/reference.md](docs/reference.md#verification-in-full-moved-from-the-readme).

## Latency: what was measured and fixed

1. **Measured.** The live M6 run (26 Dec) timed 119 turns over HTTPS: a mean of **8.6 s** per turn.
2. **Cause.** The functions ran in iad1 (US East) while the Neon database is in Singapore, and a turn makes about 35 database round trips one after another. Replaying 21 turns with a fixed 220 ms delay per round trip gave a 7.0 s median; at 2 ms it was 0.13 s. The distance, not the code or the model, explained most of the time.
3. **Fix.** `vercel.json` pins the functions to sin1, next to the database. Only the planner call to Groq now crosses the distance, once or twice per turn.
4. **After.** Three timed turns on the live site: an AI-planned search in **3.5 s** and an add in **1.3 s**. A small sample, not a repeat of the 40 intents.
5. **Group cart.** An add that once took about 12 s to reach the host (owner's observation) came from 45–57 sequential queries across the same distance, a 3 s poll, and read-only tools taking write locks under load. The region move, shared read locks and a pushed stream brought it to 33–851 ms on the live site.

Full measurement: [docs/reference.md](docs/reference.md#latency-in-full-moved-from-the-readme), and D-33, D-35 and D-36 in [docs/design-decisions.md](docs/design-decisions.md).

## Limitations

- **Simulated commerce.** Orders, payment, kitchen and delivery are simulated. The ETA uses the city centre, without geocoding or traffic.
- **Allergen data.** Menu tags are the only allergen information, and 875 of the 3,000 dishes have none. Genie never calls a dish safe or allergen-free, and its rule is a choice made on incomplete data, not a safety guarantee.
- **AI evaluation scope.** The hosted planner was measured on the live site once (39/40). The repeated trials use the deterministic rule planner and a hostile planner, because a live repeat would exceed the free daily quota. Groq's free tier allows 100 requests a day, shared by everyone using the live site; when it runs out, Gemini or the rule planner answers, with narrower phrasing.
- **Latency evidence.** The after-fix figures come from three timed turns.
- **Accounts.** Username and passphrase only (no Google Sign-In), no password recovery, and login throttling per server instance rather than a shared rate limiter.
- **Clients and devices.** MCP was tested with MCP Inspector and the TypeScript SDK client, not Claude Desktop or Cursor. Voice input needs Chrome or Edge, and Chrome sends audio to Google for transcription; Safari and phones were not tested for voice. Accessibility was checked with automated contrast, focus and keyboard tests, not with a screen reader.
- **Language.** Hinglish is a listed vocabulary, and the rule planner understands a narrow range of English.

## Documentation

**Technical reference**
- [ARCHITECTURE.md](ARCHITECTURE.md): diagram, components, data model, key flows, trade-offs.
- [docs/mcp-server.md](docs/mcp-server.md) and [docs/commerce-api.md](docs/commerce-api.md): the tool contract.
- [docs/conversational-architecture.md](docs/conversational-architecture.md) and [docs/conversation-recovery.md](docs/conversation-recovery.md): the chat design.

**Evidence**
- [docs/quality-scorecard.md](docs/quality-scorecard.md): quality targets and measured results.
- [docs/brief-compliance.md](docs/brief-compliance.md): each clause of the brief with its evidence.

**Development archive**
- [docs/design-decisions.md](docs/design-decisions.md): the key decisions at a glance, then the full engineering log (D-01 to D-44) with each change's reasons, trade-offs and test results.
- [docs/reference.md](docs/reference.md): the verification history by round, the Genie page guide, the test kitchen, the MCP harness, the M6 method, data limits, and the full versions of sections shortened here.
- [docs/ai-assistant-evaluation.md](docs/ai-assistant-evaluation.md): the evaluation method set out in R33, with the later results.

## AI usage log

Built by the owner with two AI coding agents, Codex and Claude Code. The owner made the product and safety decisions, reviewed every change and its tests, and keeps this log current.

- **23 Dec • Codex:** requirements review, setup, catalogue checks, the eval-token handler, the PostgreSQL repository and race tests, SDK interoperability tests, the test kitchen, the web account, and the Genie controller and safety layer.
- **23 Dec • Claude Code:** research and contract review, domain rules, MCP schemas and tool handlers, the `/mcp` route, the checkout domain and its PostgreSQL store, and the test harnesses.
- **23–24 Dec • Claude Code (R29–R35):** the model provider, the rule planner and fallbacks, recovery from false pauses, the milder swap, tracking, the usual, Hinglish, and the owner's three-layer design.
- **25–27 Dec • Claude Code (R36–R61):** the interface and themes, voice, group orders, weather, the allergy rule, planner failover, the MCP harness and forms, the live M6 run, the live group cart and the region fix.
- **27 Dec • Claude Code (R62–R69):** the interview guide, the docs brought in line with tested results, and the local R63–R67 changes.

Each agent cross-reviewed the other's work, and fixes were retested before integration. The full log is in [docs/reference.md](docs/reference.md#ai-usage-log-in-full-moved-from-the-readme).

**Commit authorship.** Every commit is the owner's, Sumit Dutiyachand. Commits written with Claude Code name it as co-author. Some commits show a grey avatar on GitHub because they recorded the Mac's local email address; [`.mailmap`](.mailmap) maps it to the owner, and the details are in [docs/reference.md](docs/reference.md#commit-authorship-in-full-moved-from-the-readme).
