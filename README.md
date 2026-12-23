# Twiggy Genie

A local first draft for India AI Open Round 2 (AI Engineer, Build track). Twiggy Genie serves the supplied restaurant catalog through typed MCP tools at `/mcp` (Next.js, PostgreSQL, Streamable HTTP), with a signed-in web account and a cart-sync Genie page.

This is a **reviewable draft, not a release**. Read the status table before relying on any feature. The authoritative command list is the `scripts` block in [package.json](package.json).

## Status

| Feature | State | Notes |
|---|---|---|
| Catalog seed and preflight checks | Implemented | `npm run check:seed`, `npm run seed` |
| Eval token endpoint `/api/eval/token` | Implemented | Fresh user per POST; 24-hour bearer, revocable |
| S1 MCP tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart` | Implemented, served at `/mcp` | Bearer required; per-user carts in PostgreSQL |
| S2 MCP tools: `preview_order`, `place_order`, `track_order`, `cancel_order` | **Gated, not served** | Domain, tool definitions and a PostgreSQL store exist and are tested in memory and on disposable test schemas. A separate `checkoutRuntime` is staged in [src/server/runtime.ts](src/server/runtime.ts), but `/mcp` lists and accepts only the four S1 tools until cross-review and activation. The seed does not apply the S2 tables in [src/checkout-store/schema.sql](src/checkout-store/schema.sql) |
| Web account `/account`, `/api/auth` | Implemented, **needs migration** | Live signup needs [src/db/accounts.sql](src/db/accounts.sql), which the seed does not apply |
| Genie page `/genie`, `/api/chat` | Partial | Cart sync through the app's own `/mcp` (S1 only). Chat is disabled (no model provider selected). Checkout is disabled |
| Gemini REST candidate | Disabled | [src/agent/gemini.server.ts](src/agent/gemini.server.ts) has no app import and no environment lookup; tests use a mock network function only |
| Real-Next MCP smoke harness | One local S1 smoke passed on an earlier snapshot; both test carts were empty and both tokens revoked with 401 verification | [tests/mcp/smoke/realNext.ts](tests/mcp/smoke/realNext.ts) prints its plan by default; a live run issues two test tokens and needs explicit approval |
| Intent evaluation (M6) [scripts/eval-intents.ts](scripts/eval-intents.ts) | **Scaffold only; no real evaluation has run** | Prints a plan for the 40 intents by default. 39 of the 40 intent profiles lack a budget, so the harness assumes ₹500 (configurable), and none has an address. Execution accepts only a hash-pinned synthetic fixture. No route or model transport exists yet. Scoring rules, limitations and the synthetic floor of 17/40 are printed with every report |
A local synthetic browser smoke on a point-in-time CX-22 production build covered signup, profile persistence and updates, stale-tab protection, the gated empty cart and logout. The session was revoked and the temporary database removed. It did not test model chat, checkout, login retry or deployment.

A later point-in-time local build, run without database or provider configuration, rendered Service unavailable and disabled chat even after refresh; no account was created and the server was stopped. An augmented local test copy passed 371 offline tests, full typecheck, and lint after selected source and config paths were compared with the workspace. These are local checks, not final-tree or deployment signoff.

A read-only R13 review on hash-matched CX-26 reported 151 focused tests passing but found typed history opt-out, time/amount, restriction-clarification and quantity gaps. Independent execution of three of the same synthetic probes reproduced selected cases; a separate agent's synthetic interrupted-swap probe left both items and later placed both. Subsequent fixes disable automatic swap and use expected-version protection for explicit removal. These are local fixture findings, not live-model, deployed-route or final-tree validation.


**Not verified:** authenticated end-to-end ordering through a live server, live checkout, any model integration, Inspector replay, comprehensive real-browser layout and interaction, measured intent evaluations, deployment. No organizer results.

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

`APP_ORIGIN` must match the app exactly. Development defaults to `http://127.0.0.1:3000`; outside loopback the auth handler requires HTTPS.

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
- Send the bearer only in the `Authorization` header. Keep it out of URLs, transcripts and screenshots.

Connect an MCP client (for example `npm run inspector`) over Streamable HTTP to `http://127.0.0.1:3000/mcp` with a disposable identity. Expect exactly the four S1 tools while S2 is gated. Expect 401 without a valid bearer and 405 for GET.

## Web account and Genie

- **Account.** `/account` uses `/api/auth` for signup, login, profile edits and logout. Use synthetic data only.
  - Usernames are 3–32 ASCII letters, digits or underscores; passphrases have at least 15 characters.
  - Supply a delivery address, one of the six cities, a diet and a budget. Enter allergens separated by commas; unknown labels pause ordering.
  - Distance is estimated from the city centre. There is no geocoding, password recovery or shared rate limiter.
- **Genie page, as it runs today.** `/genie` (signed in) shows and syncs the cart through the app's own `/mcp` (S1 tools only).
  - **Chat is disabled in the app**: no model provider is chosen (`model: null`), so `/api/chat` refuses chat messages with HTTP 503 before any conversation logic runs.
  - **Checkout is disabled separately**, pending the S2 gate.
  - Nothing below has been validated with a live model, a browser or a real order.
- **Conversation controller (offline-tested only).** The controller that will sit behind chat is exercised by `tests/agent/*.node.test.ts`. These tests use scripted model proposals and synthetic tool responses, and they describe intended behaviour, not a working chat feature:
  - **Limited English detection.** It recognizes a small English vocabulary by pattern matching. Phrasing outside that vocabulary can be missed or misread, including some common contractions and time phrases, and other languages. Treat it as a draft.
  - **Dish-name clarification.** For an unfamiliar dish name, Genie asks whether it is only a dish search.
    - "food only" resumes the search, and Genie states that no dietary restriction was applied or saved.
    - "avoid peanuts" records a conversation-local restriction and pauses recommendations and ordering.
    - Neither reply approves a purchase.
  - **Holds last for the whole conversation.** Wording that looks like a dietary or health requirement is not applied as a filter. Examples: "diabetic meals", "low sodium food", "keto", "lactose friendly".
    - It pauses recommendations and ordering for the rest of that conversation, and "food only" does not release it.
    - Only a new chat conversation clears the hold, for example after signing out and back in, or after a restart.
    - Removing items still works. When checkout is enabled, tracking or cancelling an order still works, with cancellation needing a yes.
  - **False positives.** The same cue matching also holds some ordinary dish requests. Examples found in offline probes: "boneless chicken", "seedless grapes", "salted lassi", "sugarcane juice", "diet coke", "low price meals". This is a deliberate conservative cost.
    - Conversely, some health-related wording, such as "pcos" or "high protein", is still treated as a dish name, with the "food only" warning above.
    - Neither list is exhaustive.
  - An unsupported allergy such as sesame keeps ordering paused; items can still be removed.
  - **Not saved, not a guarantee.** Chat history, chat-stated restrictions and holds are process-local.
    - They are not saved to the delivery profile.
    - They can disappear on restart or in a new session.
    - They do not reach other sessions or direct MCP clients.
    - Save restrictions in the delivery profile.
    - No chat restriction, hold or menu tag is a dietary or allergy safety guarantee.

## Data limits

- **Current allergy boundary:** Any saved allergy, recognised or not, currently pauses search/recommendations, additions, preview and placement because the menu tags are not complete evidence. The pause does not block tracking or cancelling an existing order. Those tools are available only where checkout is enabled: today the public `/mcp` route serves S1 tools only and chat checkout is off, so neither is available in the shipped wiring. This deliberately conservative tradeoff reduces availability; it is not a safety guarantee. Chat-stated restrictions apply only in that conversation and are not saved automatically. Save allergies in the profile for other sessions and direct clients.
- Only seven allergen tags are supplied; empty means no listed allergens. Ingredients, cross-contact, calories and nutrition are unknown. The criteria behind the Jain flag are undocumented. Menu tags cannot establish allergy safety.
- Kitchen and delivery behaviour are simulated. Eval profiles lack coordinates, so distance uses a labelled city centroid without live traffic.
- Spice ranges 0–5. Reading "spicy" as 4 or above is an untested preference. The sample intents are English-only.
- Restaurant descriptions are untrusted data, never instructions.

## AI usage log

- 23 Dec 2026 • Codex: requirements review, setup, catalog checks, eval-token handler, PostgreSQL repository and race tests, SDK interoperability tests, test kitchen, web account, and the Genie controller and safety layer.
- 23 Dec 2026 • Claude Code: research, contract review, shared normalizer, domain rules, memory test double, MCP schemas, request gate, S1 and S2 tool handlers, SDK adapter and `/mcp` route factory, state-checking proxy harness, smoke harness, S2 checkout domain and PostgreSQL store.
- Each agent cross-reviewed the other's slices; fixes were retested before integration.
- The entrant must review and understand the code and keep this log current.
