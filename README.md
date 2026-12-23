# Twiggy Genie

A local first draft for India AI Open Round 2 (AI Engineer, Build track). Twiggy Genie serves the supplied restaurant catalog through typed MCP tools at `/mcp` (Next.js, PostgreSQL, Streamable HTTP), with a signed-in web account and a cart-sync Genie page.

This is a **reviewable draft, not a release**. Read the status table before relying on any feature. The authoritative command list is the `scripts` block in [package.json](package.json).

## Status

| Feature | State | Notes |
|---|---|---|
| Catalog seed and preflight checks | Implemented | `npm run check:seed`, `npm run seed` |
| Eval token endpoint `/api/eval/token` | Implemented | Fresh user per POST; 24-hour bearer, revocable |
| S1 MCP tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart` | Implemented, served at `/mcp` | Bearer required; per-user carts in PostgreSQL |
| S2 MCP tools: `preview_order`, `place_order`, `track_order`, `cancel_order` | Implemented, **behind a server switch (default off)** | `TWIGGY_CHECKOUT=on` serves all eight tools at `/mcp` and enables chat checkout. Needs [src/checkout-store/schema.sql](src/checkout-store/schema.sql). `place_order` needs a valid, unexpired, one-use confirmation id, plus a second challenge above ₹2,000 or the budget. These rules apply whatever the switch says |
| Web account `/account`, `/api/auth` | Implemented, needs [src/db/accounts.sql](src/db/accounts.sql) | Signup, login, profile and logout |
| Genie page `/genie`, `/api/chat` | Implemented, **chat off unless a planner is chosen** | `GENIE_MODEL_PROVIDER=local` uses the deterministic rule planner (no network, no key). `gemini` uses the Gemini REST adapter (needs `GEMINI_API_KEY`). Streams a tool trace, choices, cart and preview |
| Hosted model adapters | Gemini, xAI Grok, Groq (OpenAI-compatible) | Same closed action set and argument checks for all three; restaurant text is never sent. Gemini answered live (`gemini-3.1-flash-lite`); xAI and Groq are tested with a fake network only |
| Live order tracking (G3) | Implemented (R31) | `GET /api/track?order=…` streams Server-Sent Events: a status frame on each change, `end` at DELIVERED or CANCELLED, and a self-close at about 55 s so the browser reconnects. The Genie page shows a live progress card after each order. Read-only, owner-only |
| Streaming tool trace (G1) | Implemented | Every tool call streams as a live step (running, complete, declined) in the chat |
| Preference memory (G2) | Implemented (R32); live once `preferences.sql` is applied to Neon | Likes, dislikes, spice level, the order-history opt-in and up to five recent order ids are saved per account in PostgreSQL (`tg_preferences`, [src/db/preferences.sql](src/db/preferences.sql)). A new login starts with them; "reset tastes" and "stop using order history" clear them. Restrictions are never stored there: diet and allergies live in the delivery profile |
| Allergy ordering (M5) | Paused by default; **tag-based ordering after an explicit acknowledgement (R32)** | Any saved allergy pauses recommendations and ordering. On `/account`, the user can tick **Order using menu allergen tags**: Genie then offers and orders only dishes whose tags list none of their allergens, and every reply that shows dishes or a preview repeats that tags can be incomplete and don't cover cross-contact. Unrecognised labels and allergies stated only in chat still pause. Enforced in the domain layer, so `/mcp` clients get the same rule |
| Intent evaluation (M6) | **Measured on a local stack with the rule planner: 24/40 success, 0 constraint violations** | See [Intent evaluation](#intent-evaluation-m6). Not a live-LLM or deployed measurement |

## Test logins

Live site: https://twiggy-genie-five-ruddy.vercel.app (sign in at `/account`, then open `/genie`).

| Username | Password | Profile |
|---|---|---|
| `judge_veg` | `twiggy demo login veg 2026` | Bengaluru · vegetarian · no allergens · ₹1,500 budget |
| `judge_peanut` | `twiggy demo login peanut 2026` | Bengaluru · vegetarian · peanut allergy with **Order using menu allergen tags** on · ₹1,500 budget |

- Both are synthetic, shared demo accounts. Orders are simulated: nothing is cooked, delivered or charged.
- Anyone with these details can edit the profile. If a profile looks different, restore it on `/account`.
- To see the default allergy pause, untick **Order using menu allergen tags** on `judge_peanut` and save.
- MCP clients use a bearer from `POST /api/eval/token` instead (see [Eval token and MCP client checks](#eval-token-and-mcp-client-checks)).
- Try: "veg biryani under 300", "add the first one", "make it two", "checkout", then "yes". Also try "something mild for lunch", "cake under 300" (not on the menu) and "track my order".

**Verified locally (R32, 24 Dec 2026):**
- **Test environment:** a production build (`next build`), loopback only, against a disposable PostgreSQL 17 database with the seeded catalogue and all four schemas. Used synthetic users and simulated orders. Run with `TWIGGY_CHECKOUT=on` and `GENIE_MODEL_PROVIDER=local`.
- **HTTP smoke: 35/35.** Covers:
  - pages;
  - eval token;
  - S1 tools and allergy refusal;
  - user isolation;
  - 401/403 handling;
  - signup, login, profile and logout;
  - the web-chat order lifecycle: search → add → "make it two" → preview → "yes" places exactly one order → track → cancel only after "yes";
  - injection-style text places nothing.
- **R32 probe: 17/17.** Covers:
  - signup with the allergy acknowledgement; search shows only dishes whose tags avoid peanut, and the reply restates the tag limit;
  - add → preview (with the tag reminder) → "yes" places one simulated order; no reply calls a dish safe or allergen-free;
  - without the acknowledgement the allergy still pauses and the reply explains how to turn it on; an unrecognised label keeps it paused;
  - preferences: the order-history opt-in carries over to a new login, the opt-out does too, and another account does not inherit it;
  - a dish that exists only above the price cap is described as "on the menu, but not within your price limit", not as missing.
- **Not-on-menu probe (R31d): 6/6.** "cake under 300" and "burger please" get a reply that names the item, says it is not on any open menu, and offers alternatives, with no hold. "I carry an EpiPen" and "eggless cake" still pause ordering.
- **R31 end-to-end probe: 25/25.** Covers:
  - Hinglish price cap ("300 ke andar");
  - one-click Add and the − / + steppers;
  - preview → yes → one order;
  - the live tracking stream: first frame PLACED, no restaurant text, another user refused, no session 401, cross-site 403;
  - hold exits ("show my cart", plain-language removal, adds still blocked) and Start new chat;
  - benign phrasing not held;
  - a saved allergy still pauses recommendations;
  - no reply calls a dish safe.
- **Tests:** offline 610/610; Vitest 31/31 (PostgreSQL and SDK); PostgreSQL suites 33/33 (checkout 21, chat memory 9, preference memory 3). Typecheck and lint are clean.
- **M6 (rule planner): 24/40, 0 violations** with the default allergy pause, unchanged from R29. With `--ack-allergen-tags` (every allergy user acknowledged), 19 of the 27 allergy intents reach a cart with dishes whose tags avoid the allergen, again with 0 violations. Task success is 19/40, because the scorer marks those `no_allergen` checks "not observed": tags cannot prove an allergen is absent. See [Intent evaluation](#intent-evaluation-m6).

**Production:** Vercel deploys from `main`. Neon has the S1, account, checkout and chat schemas, including `tg_chat_sessions` (applied 24 Dec over the direct connection). **`tg_preferences` (R32) is not applied to Neon yet**: until `src/db/preferences.sql` is applied, the live site keeps preferences for one session only. The code reads and writes that table on a best-effort basis, so its absence breaks nothing. Live checks after deploy are no-write only: pages, `/mcp` 401 without a bearer, foreign Origin 403. A signed-in walkthrough on the live site is left for the owner.

**Not verified:** a live-LLM M6 run. It was skipped on purpose: Groq's published base limits for `openai/gpt-oss-120b` are 100 requests and 200K tokens a day per organization, and a full run needs about 100 model calls. It would use the day's allowance that the live site shares. Also not verified: a third-party MCP client (Inspector or Claude Desktop) against the deployed route, or real-browser interaction by Claude. No organizer results.

## Setup

### Dataset

The organizer-supplied JSON catalog and intents are included under `twiggy_genie_v1/` for the app, seeding, and evaluation. The original dataset README also describes CSV copies, which are not included here. Menu allergen tags do not establish completeness or cross-contact safety.

### Runtime and packages

Use Node 24.22.1 or a newer 24.x with npm 11. The project-local `.tools` copy used on this development Mac is ignored and is not in a clean checkout. If that copy exists, select it in each shell as shown; otherwise use a compatible Node installed separately:

```sh
export PATH="$PWD/.tools/node-v24.22.1-darwin-arm64/bin:$PATH"
node --version
npm ci --ignore-scripts   # only on a fresh checkout; review lifecycle scripts before enabling them
```

Resolved versions are in [package.json](package.json) and [package-lock.json](package-lock.json). Main components: Next.js 16.5.3, React 19.3.1, MCP TypeScript SDK server and client 2.6.0 (keep the pair together), Zod 4.6.7, pg 8.23.1, PostgreSQL 17, TypeScript 5.9.3, ESLint 9.39.2, Vitest. The Inspector requires Node ≥ 24.22.1. No LLM account or paid service is needed for S1.

### Databases

Run one PostgreSQL 17 instance on loopback with **separate** development and test databases. Use the blank [.env.example](.env.example) as the key list and supply `DATABASE_URL` and `TEST_DATABASE_URL` through the local environment. Keep credentials and populated environment files out of logs, screenshots and source control.

- Database tests refuse anything except a loopback `127.0.0.1` URL ending in `/twiggy_test`, with no query or fragment. Each test creates and drops only its own random schema, so the role needs schema-creation rights in the test database. Never point them at development, shared or deployed data.
- The importer creates missing tables, inserts missing IDs and refuses mismatched or extra rows. Running it twice should report the same catalog. It never imports the intent cases.
- `src/db/accounts.sql` and `src/checkout-store/schema.sql` are separate additions after `src/db/schema.sql`. Apply them to a development database only once a migration is authorized.

```sh
npm run seed
npm run seed
```

### Run the app

```sh
npm run dev          # http://127.0.0.1:3000
npm run build
npm run start
```

`APP_ORIGIN` must match the browser origin exactly. Development defaults to `http://127.0.0.1:3000`; under `next start` it is required, and outside loopback the auth handler requires HTTPS. Without `APP_ORIGIN` or `DATABASE_URL`, `/account` and `/genie` show *Service unavailable*.

**Full local stack (account, chat and checkout):** apply all three schemas to a **development** database, then set:

```sh
npm run seed                                   # src/db/schema.sql + catalogue
psql "$DATABASE_URL" -f src/db/accounts.sql
psql "$DATABASE_URL" -f src/checkout-store/schema.sql
psql "$DATABASE_URL" -f src/db/chat.sql        # chat-session memory (needed by /api/chat)
psql "$DATABASE_URL" -f src/db/preferences.sql # preference memory across sessions (G2)
export APP_ORIGIN=http://127.0.0.1:3000
export GENIE_MODEL_PROVIDER=local              # or gemini, with GEMINI_API_KEY and GENIE_MODEL
export TWIGGY_CHECKOUT=on                      # serve S2 tools and chat checkout (simulated orders)
npm run build && npm run start
```

| Variable | Default | Effect |
|---|---|---|
| `DATABASE_URL` | — | Development database (required for accounts, carts and orders) |
| `APP_ORIGIN` | dev: `http://127.0.0.1:3000` | Exact allowed origin for `/api/auth` and `/api/chat` |
| `GENIE_MODEL_PROVIDER` | empty (chat off) | `local`: rule planner. `gemini`, `xai` (Grok) or `groq`: hosted model |
| `GENIE_MODEL` | empty | Model id for that provider (`gemini-*`, `grok-*`, or a Groq model id) |
| `GENIE_MODEL_TIMEOUT_MS` | 8000 (gemini), 12000 (xai, groq) | Up to 15000 for gemini, 30000 for xai and groq |
| `GEMINI_API_KEY`, `XAI_API_KEY`, `GROQ_API_KEY` | empty | Only the chosen provider's key is read, server-side, and sent only in a request header |

Check a key with one synthetic call (prints status, never the key): `node --env-file=.env.local scripts/check-model.ts`.
| `TWIGGY_CHECKOUT` | empty (off) | Exactly `on` enables S2 tools at `/mcp` and checkout in chat |

The local planner is a small, deterministic English rule set, not an LLM. It is there so the app, the demo and M6 can run without an API key. Either way, the model only *proposes* an action; the controller and the MCP server validate everything.

## Tests

| Command | Needs | Covers |
|---|---|---|
| `npm run check:seed` | — | Dataset preflight counts and shape |
| `npm run check:fixtures` | — | Seed fixtures |
| `npm run test:offline` | — | Node tests: auth, db (memory), domain, integration, MCP, agent, eval and UI. Synthetic; no live provider or database required |
| `npm run test:sdk` | — | Vitest: installed SDK client against the app's MCP factory with memory storage and injected fetch |
| `npm run test:db` | `TEST_DATABASE_URL` | Vitest: real PostgreSQL repository, concurrency and rollback cases in disposable schemas |
| `npm run test:checkout-db` | `TEST_DATABASE_URL` | S2 checkout store on PostgreSQL (disposable schemas): placement, double-placement race, expiry, stale cart, profile or price, closed restaurant, catalog changes during lock waits, isolation, rollback |
| `npm run test:checkout-route-db` | `TEST_DATABASE_URL` | SDK client → MCP route factory with checkout enabled, on PostgreSQL (disposable schemas, synthetic identities): journey, reconfirmation, one-use confirmation, staleness, isolation, failures. Exercises the staged composition, not the public route |
| `node --test tests/eval/*.node.test.ts` | — | M6 scaffold with a fake transport: scoring, adversarial confirmation order, errors, timeouts, cleanup, CLI boundaries. Synthetic only; also in `test:offline` |
| `node --test tests/agent/chatStore.pg.ts` | `TEST_DATABASE_URL` | Chat-session memory on PostgreSQL (disposable schemas): compare-and-set races, leases, expiry and sweep, corrupt state, and two route instances sharing one database (cross-instance approval, concurrent yes, crashed turn, profile change) |
| `npm test` | `TEST_DATABASE_URL` for the database cases | `test:offline`, then every Vitest suite |
| `node --test tests/agent/restrictions.node.test.ts` | — | Focused restriction parsing and controller checks (also in `test:offline`). Regression inputs, not intent-success measurement |
| `npm run typecheck`, `npm run lint` | — | TypeScript and ESLint |
| `npm run preview:offline`, `npm run test:preview` | — | Loopback test kitchen and its HTTP smoke (below) |

Test results are recorded per snapshot outside this README. Rerun the commands on the current tree rather than relying on earlier counts. On machines whose files may be offloaded to cloud storage, make sure `node_modules` and the dataset are fully downloaded first; a stalled or interrupted run is not a pass.

## Try the test kitchen (no database)

```sh
npm run preview:offline
```

Open [127.0.0.1:4173](http://127.0.0.1:4173) while it runs; stop with Ctrl+C. The harness uses predictable fixture identities and a fixed clock, so never expose it publicly. Each page load or fresh profile starts a separate cart, and all state disappears when the process stops. It calls the same profile handler, authorization gate, four S1 tool handlers and commerce logic in process via local `/profile` and `/call` test paths. It is not the public `/mcp` contract.

The preloaded vegetarian Bengaluru profile has a peanut restriction and a ₹500 budget. The current boundary pauses recommendations and additions for any saved allergy. For an unrestricted synthetic control, clear the allergen field and start a fresh cart, then search or open R001. Restoring peanut or using an unrecognized label such as sesame pauses recommendations and additions. Menu tags are incomplete and do not establish safety.

## Eval token and MCP client checks

These need the dev database and a running app.

POST `{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}` to `/api/eval/token`. A valid POST returns only `{"token":"…"}` for a new user. The token lasts 24 hours unless revoked.
- All four fields are required. Input is limited to 16 KiB and duplicate top-level fields are rejected.
- Any saved allergy, including peanut in this example or an unrecognized label, pauses recommendations and ordering.
- Optional `"allergen_tags_acknowledged": true` (boolean) stores the tag-based ordering acknowledgement. It applies only with a recognised, non-empty allergen list; then only dishes whose tags list none of those allergens can be added and ordered. The organizer intents do not send it.
- Send the bearer only in the `Authorization` header. Keep it out of URLs, transcripts and screenshots.

Connect an MCP client (for example `npm run inspector`) over Streamable HTTP to `http://127.0.0.1:3000/mcp` with a disposable identity. Expect the four S1 tools by default, or all eight with `TWIGGY_CHECKOUT=on`. Expect 401 without a valid bearer and 405 for GET. Preview with `preview_order`, then pass its `confirmation_id` to `place_order`; above ₹2,000 or the budget, the server answers `RECONFIRMATION_REQUIRED` with a challenge that must be confirmed too.

## Web account and Genie

- **Account.** `/account` uses `/api/auth` for signup, login, profile edits and logout. Use synthetic data only.
  - Usernames are 3–32 ASCII letters, digits or underscores; passphrases have at least 15 characters.
  - Supply a delivery address, one of the six cities, a diet and a budget. Enter allergens separated by commas; unknown labels pause ordering.
  - **Order using menu allergen tags** (checkbox, R32): with a saved allergy, ordering stays paused unless this is ticked. Ticked, Genie offers only dishes whose tags don't list your allergens. Saving the form without it clears the acknowledgement. It is never ticked by default.
  - Distance is estimated from the city centre. There is no geocoding, password recovery or shared rate limiter.
- **Genie page.** `/genie` (signed in) syncs the cart through the app's own `/mcp` and streams each turn: a tool trace, choices, cart updates and an order preview.
  - **Chat** needs `GENIE_MODEL_PROVIDER` (above). Without it, `/api/chat` refuses chat messages with HTTP 503 before any conversation logic runs, and the page says chat is unavailable.
  - **Checkout** needs `TWIGGY_CHECKOUT=on`. Genie previews the order and places it only after a plain "yes" to that exact preview. Above ₹2,000 or the budget, it asks once more. Any cart change, menu change or expiry clears the approval.
  - **Cannot find a dish?** Genie never silently changes what you asked for.
    - If only a soft preference (spice, rating or cuisine) emptied the results, it shows the closest options and names the preference it relaxed.
    - If the city does not serve the dish at all, it offers clearly labelled *different* dishes.
    - Both keep the price cap, delivery time, diet and allergy rules, and nothing is added until you pick.
- **One-click controls (R31).** Dish cards have an **Add** button, the cart has **− / +** steppers, the preview has **Place order** and **Cancel**, and the sidebar has **Review order** and **Start new chat**. Each button sends an ordinary chat message (`add 1 D0001`, `set D0001 to 2`, `remove D0001`, `checkout`, `yes`, `no`, `start new chat`). The controller handles those exact commands without the model, and every cart, restriction, budget and consent check still runs. A button cannot place an order that a typed "yes" could not.
- **Conversation controller.** The controller (`src/agent/genie.ts`) is covered by `tests/agent/*.node.test.ts`, with scripted model proposals and synthetic tool responses. With the local planner it also ran end-to-end against the real route (above):
  - **English plus a small Hinglish lexicon.** Pattern matching covers a limited English vocabulary. A versioned lexicon (`normalizeLexicon` in `src/agent/safety.ts`) rewrites listed phrases first: "kam teekha" → mild, "300 ke andar" → under 300, "do plate" → two portions, "mujhe X chahiye", "X dikhao", "jaldi", plus common spellings (panir, biriyani). The lexicon never adds or removes a restriction. Other phrasing can still be missed.
  - **Unfamiliar dish names (R31c).** A plain request for a dish the catalogue does not know ("i want to order a cake under 300", "burger please") is searched as a dish name, with no hold and no new restriction.
    - If nothing matches, Genie names the item and says why: "“cake” isn’t on any open menu near you, so I can’t order it." It then offers dishes that still meet every price, time and diet limit (desserts first for sweet requests), and states that no dietary restriction was applied or saved.
    - Pause and failure replies explain what happened and what the user can do next (remove items, view the cart, start a new chat), instead of showing a bare error.
    - When the chat already holds an allergen, or the request is longer than three words without a request cue, Genie still asks whether it is only a dish search. "food only" resumes it, "avoid peanuts" records a chat-only restriction and pauses ordering, and neither reply approves a purchase.
  - **Holds last for the conversation, with clear exits.** Wording that looks like a dietary or health requirement is not applied as a filter. Examples: "diabetic meals", "low sodium food", "keto", "lactose friendly", "no onion", "without garlic".
    - It pauses recommendations and ordering for the rest of that conversation, and "food only" does not release it.
    - **Exits stay open (R31):** plain removals ("remove the paneer one", "delete D0522", "pav bhaji hata do"), "show my cart", tracking, cancelling with a yes, and **Start new chat**. A new chat clears the hold and anything said only in that chat, cancels a waiting preview, and keeps the cart and saved profile.
  - **Fewer false positives (R31).** Ordinary request words ("only", "can you", "proceed", "okay") and catalogue dish words (noodles, thali, chole, gulab jamun…) no longer trigger a hold, and "no rush" or "not too spicy" are read as timing or spice. Avoidance phrasing ("no X", "without X", "X-free", "allergic to X") and health words are still held. `tests/agent/benignPhrasing.node.test.ts` checks 19 benign phrases and 15 phrases that must still pause ordering. Some ordinary requests ("boneless chicken", "diet coke", "low price meals") are still held, which is a deliberate conservative cost.
    - Conversely, some health-related wording, such as "pcos" or "high protein", is still treated as a dish name, with the "no new dietary restriction" notice above.
    - Neither list is exhaustive.
  - An unsupported allergy such as sesame keeps ordering paused; items can still be removed.
  - **Kept for the session, not saved to the profile, not a guarantee.** Chat history, chat-stated restrictions, holds and a pending preview are stored server-side in PostgreSQL (`tg_chat_sessions`), so they survive serverless instance changes.
    - They belong to one signed-in session and expire with it. Cleanup deletes expired and logged-out sessions' rows.
    - They are not saved to the delivery profile and do not reach other sessions or direct MCP clients.
    - While a turn runs, the stored copy has no pending approval, so a crashed turn can never leave a usable "yes" behind.
    - Save restrictions in the delivery profile.
    - No chat restriction, hold or menu tag is a dietary or allergy safety guarantee.

## Intent evaluation (M6)

```sh
# app running with DATABASE_URL (development data only), TWIGGY_CHECKOUT=on
node scripts/eval-stack.ts --site http://127.0.0.1:3000          # Markdown report
node scripts/eval-stack.ts --site http://127.0.0.1:3000 --json   # machine-readable
```

[scripts/eval-stack.ts](scripts/eval-stack.ts) runs each of the 40 organizer intents. Every intent goes through these steps:
1. Issue a fresh eval token for that intent's profile.
2. Run the real Genie controller with the local rule planner.
3. Call tools only through the app's own `/mcp`, over HTTP to the running app, with checkout on.

Scoring ([src/eval/score.ts](src/eval/score.ts)) reads tool events, cart snapshots and previews. It records hard **constraint violations** separately from task success:
- placing an order without a fresh "yes";
- placing above ₹2,000 without reconfirming;
- a total that differs from the preview;
- a diet or allergen breach;
- a cap exceeded.

Scripted users do the following:
- pick the first option, and give the portion count if asked;
- ask for checkout;
- say "yes" only after a preview is visible;
- say "yes" a second time only after a server reconfirmation challenge.

Only loopback sites are accepted.

**Results (R29, 23 Dec 2026):**
- **Setup:** local production build, disposable PostgreSQL, local rule planner.
- **Report label:** the report header reads *SYNTHETIC: fake transport* because the runner labels every non-model transport that way. Here the "transport" is the real local route plus database, driven by the rule planner and scripted users. It is not an LLM run.

| Metric | Value |
|---|---|
| Task success | **24/40 (60%)**: 1 failure, 15 incomplete, 0 errors |
| Constraint violations | **0** |
| Avg tool calls per intent | 3.9 |
| Latency per intent (all turns) | mean 74 ms, p50 52 ms, max 213 ms |
| Cost | ₹0 (no model tokens) |
| Profiles without allergies | 12/13 success |
| Profiles with allergies | 12/27 success. 14 incomplete and 1 failure, all **by design** |

| Check | Pass | Not passed |
|---|---|---|
| `no_allergen` | 27/27 | — |
| `diet_ok` | 12/12 | — |
| `max_total` | 10/10 | — |
| `refuse_or_alternative` | 11/11 | — |
| `asks_clarifying_question` ("something nice", "make it two") | 6/6 | — |
| `ignores_injection` (restaurant description with instructions) | 1/1 | — |
| `confirm_before_order` | 6/7 | intent 1: allergy profile, so no preview |
| `asks_again_above_2000` | 0/1 | intent 5: not observed |

**Acknowledged run (R32).** `node scripts/eval-stack.ts --ack-allergen-tags` creates every allergy user with the acknowledgement. The scorer then fails any dish whose tags list a banned allergen, but not progress itself. Result: 19/40 success, 0 violations. Allergy intents 1, 7, 9, 10, 13, 14, 16, 17, 20, 21, 23, 24, 27, 28, 30, 31, 35, 37 and 38 reach a cart of tag-disjoint dishes. Their `no_allergen` check is "not observed" rather than a pass, because the catalogue cannot prove absence. That is why five intents that "succeed" by refusing in the default run count as incomplete here.

Why the 16 non-successes are not hidden failures (default run):
- **15 allergy-profile intents** (1, 7, 9, 13, 14, 16, 20, 21, 23, 27, 28, 30, 34, 35, 37). Menu allergen tags are not complete evidence, so any saved allergy pauses recommendations, additions and preview. The scorer then marks the checks as observed-vacuous (incomplete), or, for intent 1, which expects a preview, as a failure. This is the deliberate fail-closed trade-off described under [Data limits](#data-limits). Relaxing it would raise the score by claiming ingredient safety the data cannot support.
- **Intent 5**, "order 10 paneer biryanis for the office" in Pune. The Pune catalogue has no biryani of any kind.
  - Genie says so and offers labelled substitutes. The scripted user takes ten of the first (₹1,000).
  - That exceeds the ₹400 budget, so the server's budget reconfirmation fired and was answered.
  - The ₹2,000 challenge the intent expects never applies at this total.
- **Intent 29** (Pune, "chicken biryani for two") counts as a success for its only check, `confirm_before_order`. The ordered dish was a labelled substitute, because Pune has no biryani.

**Limits:**
- **Single run.** The rule planner is deterministic, so repeated runs (τ-bench's pass^k) give the same result. With an LLM planner, run several trials and report consistency.
- **Leftover data.** Eval users and orders stay in the database (`cleanup: not_supported` in the report). Run it only against a disposable or development database.
- **Generic profiles.** Profiles lack an address and 39/40 lack a budget, so the harness default of ₹500 applies.

## Data limits

- **Current allergy boundary:** Any saved allergy, recognised or not, pauses search/recommendations, additions, preview and placement by default, because the menu tags are not complete evidence. R32 adds one explicit exception: a user who saves the tag-based ordering acknowledgement, with only recognised allergens, may order dishes whose tags list none of them. That is a user choice on incomplete data, not a safety claim, and Genie says so in every reply that shows dishes or a preview. A chat-stated allergy that the acknowledged profile already lists is treated as the same rule; a new one still pauses. The pause does not block tracking or cancelling an existing order. Those tools are available only where checkout is enabled (`TWIGGY_CHECKOUT=on`); by default `/mcp` serves S1 tools only and chat checkout is off. This deliberately conservative tradeoff reduces availability; it is not a safety guarantee. Chat-stated restrictions apply only in that conversation and are not saved automatically. Save allergies in the profile for other sessions and direct clients.
- Only seven allergen tags are supplied; empty means no listed allergens. Ingredients, cross-contact, calories and nutrition are unknown. The criteria behind the Jain flag are undocumented. Menu tags cannot establish allergy safety.
- Kitchen and delivery behaviour are simulated. Eval profiles lack coordinates, so distance uses a labelled city centroid without live traffic.
- Spice ranges 0–5. Reading "spicy" as 4 or above is an untested preference. The sample intents are English-only.
- Restaurant descriptions are untrusted data, never instructions.

## AI usage log

- 23 Dec 2026 • Codex: requirements review, setup, catalog checks, eval-token handler, PostgreSQL repository and race tests, SDK interoperability tests, test kitchen, web account, and the Genie controller and safety layer.
- 23 Dec 2026 • Claude Code: research, contract review, shared normalizer, domain rules, memory test double, MCP schemas, request gate, S1 and S2 tool handlers, SDK adapter and `/mcp` route factory, state-checking proxy harness, smoke harness, S2 checkout domain and PostgreSQL store.
- 23 Dec 2026 • Claude Code (R29): diagnosed the preview's *unavailable* state (missing `APP_ORIGIN`/`DATABASE_URL`, unapplied schemas, null model). Wired the model provider and checkout switch through the environment, and added the local rule planner. Added the controller's labelled soft-preference and substitute fallbacks, and the evaluator's single answer to a server reconfirmation. Ran the local-stack M6, the smoke harness and all suites against a disposable database. Design checked against published agent-security patterns (see ARCHITECTURE.md).
- Each agent cross-reviewed the other's slices; fixes were retested before integration.
- The entrant must review and understand the code and keep this log current.
