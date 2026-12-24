# Twiggy Commerce API: how it is implemented

This page covers the part of the brief that says "Seed your Twiggy Commerce API from these files": restaurants, menus, carts, orders, the order-status simulator and dataset seeding. The MCP transport and auth path have their own page, [mcp-server.md](mcp-server.md). Both diagrams were checked against the source on 24 Dec 2026 (round R33).

Status labels:
- **Implemented**: the code exists and a route or test harness uses it today.
- **Default-off**: implemented, but only switched on by `TWIGGY_CHECKOUT=on`.
- **Simulated**: deliberately not real-world (ETA, delivery progress, payment).
- **Not built**: named here so that nobody assumes it exists.

Every order is simulated. Menu allergen tags are incomplete, and nothing here is an allergy or ingredient guarantee.

## 1. Components and connections

### 1a. Dataset seeding (run once per database)

```mermaid
flowchart LR
  FILES["twiggy_genie_v1/<br/>restaurants.json<br/>dishes.json"]
  CLI["scripts/seed.ts<br/>npm run seed"]
  SEED["src/db/seed.ts<br/>readCatalog → inspectCatalog<br/>→ bootstrap"]
  T1[("tg_restaurants<br/>tg_dishes")]
  FILES --> SEED
  CLI --> SEED
  SEED -- "insert, ON CONFLICT DO NOTHING;<br/>then deep-equal check" --> T1
```

`inspectCatalog` lives in [src/db/seed-input.ts](../src/db/seed-input.ts). [scripts/seed-check.ts](../scripts/seed-check.ts) runs the same checks without a database.

### 1b. Runtime: tools → services → rules, simulator and storage

```mermaid
flowchart TB
  ADJ["MCP tool handlers (context only)<br/>src/mcp/tools.ts<br/>src/mcp/checkoutTools.ts"]

  S1["Commerce service, S1<br/>implemented<br/>src/domain/commerce.ts<br/>searchRestaurants<br/>getMenu · addToCart<br/>viewCart"]
  S2["Checkout service, S2<br/>default-off<br/>src/domain/checkout.ts<br/>previewOrder<br/>placeOrder<br/>trackOrder<br/>cancelOrder"]

  RULES["Pure rules<br/>validate.ts<br/>eligibility.ts<br/>eta.ts"]
  SIM["Order-status simulator<br/>simulated, no timers<br/>src/domain/orderTimeline.ts<br/>statusAt · timeline"]

  R1["src/db/postgres.ts<br/>postgresRepo<br/>transactionRepo"]
  R2["src/checkout-store/postgres.ts<br/>postgresCheckoutRepo"]

  T1[("tg_restaurants<br/>tg_dishes")]
  T2[("tg_users<br/>tg_carts · tg_lines")]
  T3[("tg_confirmations<br/>tg_challenges<br/>tg_orders")]

  ADJ --> S1
  ADJ --> S2
  S1 --> RULES
  S2 --> RULES
  S2 -- "track, cancel" --> SIM
  S1 --> R1
  S2 --> R2
  R2 -- "reuses reads,<br/>cart writes" --> R1
  R1 --> T1
  R1 --> T2
  R2 --> T3
```

Arrows mean "calls" or "reads/writes". The MCP tool handlers are the services' only callers. Genie's chat and the live-tracking stream reach the services only through `/mcp`, never by importing them.

## 2. Order lifecycle (simulated)

```mermaid
stateDiagram-v2
  [*] --> PLACED: place_order commits
  PLACED --> ACCEPTED: +1 min
  ACCEPTED --> PREPARING: +2 min
  PREPARING --> OUT_FOR_DELIVERY: at prep minutes
  OUT_FOR_DELIVERY --> DELIVERED: at ETA (prep + travel)
  PLACED --> CANCELLED: cancel_order
  ACCEPTED --> CANCELLED: cancel_order
  DELIVERED --> [*]
  CANCELLED --> [*]
```

`CANCELLED` is drawn as a state for readability. In the code it is `cancelledAt` on the order record, and `orderView` reports it next to the time-derived status. When the dispatch time is two minutes or less, ACCEPTED and PREPARING move to one third and two thirds of it, so the five states stay distinct and in order (`timelineOffsets`). When travel is 0, OUT_FOR_DELIVERY is at ETA − 0.5 min.

## 3. Walkthrough

1. **Seeding.** `npm run seed` runs [scripts/seed.ts](../scripts/seed.ts), which opens a pool from `DATABASE_URL` and calls `seed()` in [src/db/seed.ts](../src/db/seed.ts).
   - `readCatalog()` reads the two JSON files and runs `inspectCatalog` ([src/db/seed-input.ts](../src/db/seed-input.ts)), which counts and checks the rows.
   - `bootstrap()` applies [src/db/schema.sql](../src/db/schema.sql) and inserts each row as JSONB with `ON CONFLICT (id) DO NOTHING`.
   - It then reads both tables back and compares them with the files using `isDeepStrictEqual`. Any drift or extra row throws "Catalog mismatch" and the transaction rolls back. This makes seeding twice safe and means it never overwrites an existing catalogue.
2. **Restaurants and menus.** `searchRestaurants` and `getMenu` validate input (`validate.ts`), lock the caller's profile row (`withProfile` → `lockProfile`) and read the catalogue.
   - Closed restaurants are left out of search unless `include_closed` is set.
   - ETA is modelled as `prep_minutes + ceil(distance × 1.3 × 60 / 20 km/h)`, using haversine distance from the profile address or a labelled city centroid ([eta.ts](../src/domain/eta.ts), constants in `ETA_MODEL` in [types.ts](../src/domain/types.ts)).
   - Diet and allergen-tag eligibility comes from `blockReasons` ([eligibility.ts](../src/domain/eligibility.ts)).
   - Menu descriptions are returned as untrusted data.
3. **Carts.** `addToCart` locks the profile, then re-checks eligibility for the dish against that profile.
   - The checks run in this order: unsupported allergen, out of service area, `RESTAURANT_CLOSED`, diet, allergen tag, then `DIFFERENT_RESTAURANT`. The last one rejects the add and keeps the original cart unchanged.
   - It enforces the 1–50 line limit and writes through `saveCart` with an expected version (compare-and-set on `tg_carts.version`). Only an unversioned additive edit is retried, up to 3 times. Any other conflict returns `CART_CONFLICT`.
   - `viewCart` rebuilds the view from current catalogue prices (`buildCartView`), so totals are always derived on the server.
4. **Orders (default-off).** With `TWIGGY_CHECKOUT=on`, `previewOrder` writes a single-use confirmation to `tg_confirmations`. It expires after 10 minutes and is bound to the owner, cart version and profile version.
   - `placeOrder` re-validates under row locks.
   - Over ₹2,000, or over the profile budget, the first call commits a challenge (`tg_challenges`, 5 minutes) and places nothing.
   - The second call, with `challenge_id`, consumes the confirmation and challenge once, inserts one immutable `tg_orders` row (a snapshot that includes the prep and travel minutes the simulator needs) and clears the cart, all in the same transaction.
5. **Order-status simulator.** Nothing runs in the background. `track_order` and `cancel_order` compute the status from the stored `placedAt`, `prepMinutes` and `travelMinutes` and the current clock (`statusAt`, `timeline`).
   - Cancelling is allowed only while the order is PLACED or ACCEPTED, and the status is judged after the order lock is taken.
   - Both tools return `NOT_FOUND` for an order the caller doesn't own.
   - A server restart loses nothing, because there is no timer state.
6. **Adjacent interfaces (context only).** [src/mcp/tools.ts](../src/mcp/tools.ts) and [src/mcp/checkoutTools.ts](../src/mcp/checkoutTools.ts) map the eight tool names onto these service methods. [src/server/runtime.ts](../src/server/runtime.ts) builds the repositories from one pooled `DATABASE_URL`. The live-tracking stream, [app/api/track/route.ts](../app/api/track/route.ts) with [src/agent/tracking.ts](../src/agent/tracking.ts), polls `track_order` through `/mcp` every 3 s for up to 55 s.

## 4. Brief expectation versus implementation

| Brief expectation (source) | Status | Where |
|---|---|---|
| Seed the Commerce API from the dataset files; keep ids unchanged (twiggy_genie_v1/README.md) | Implemented. The rows are stored verbatim as JSONB, keyed by the original id. | src/db/seed.ts |
| Load 120 restaurants and 3,000 dishes twice without duplication (project acceptance summary, FIRST_DRAFT_PROMPT.md, M2) | Implemented. Re-running is a no-op because of `ON CONFLICT` plus the drift check. | src/db/seed.ts |
| ETA = prep + travel from coordinates (dataset README) | Implemented and simulated. Haversine × road factor 1.3 at 20 km/h; no traffic or rider data. | src/domain/eta.ts |
| `is_open: false` must not take orders (dataset README) | Implemented. `RESTAURANT_CLOSED` at add, and again at preview and placement. | eligibility.ts, checkout.ts |
| Apply diet, price, spice and ETA to the same dish; cuisine and rating to restaurants (M2) | Implemented. | commerce.ts, validate.ts |
| Keep the original cart across restaurant switches (M2) | Implemented by rejecting the add (`DIFFERENT_RESTAURANT`). There is no prompt to switch carts. | commerce.ts |
| Server-derived prices and reconcilable totals (M2) | Implemented. | commerce.ts `buildCartView` |
| PLACED → … → DELIVERED with the D7 clock; owner-only track and cancel (M2/M3 S2) | Implemented, default-off. | orderTimeline.ts, checkout.ts |
| Hard spending caps, one-use challenge above ₹2,000 (M2/M3 S2, M5) | Implemented, default-off. | checkout.ts |

**Not built**, or deliberately outside this API:
- Real payment, restaurant-side acceptance, riders or location tracking: the simulator stands in for all of them.
- Opening hours checked against the clock. `open_hours` is returned as text, and `is_open` from the dataset is the only order gate.
- Push or webhook notifications. Tracking is a polled, read-only SSE stream.
- A multi-restaurant cart, or a "replace my cart" flow.
- Any admin or catalogue-editing API. The catalogue is read-only after seeding.

## 5. Limitations of this diagram

- It shows the code's structure, not deployment. Which database, region and `TWIGGY_CHECKOUT` value the live site uses is not visible from the source (see [mcp-server.md](mcp-server.md)).
- "reuses reads, cart writes" summarises `postgresCheckoutRepo(database, repo, transactionRepo)`. The exact lock order (profile, then confirmation or challenge, then catalogue `FOR SHARE`) is documented in the comments in checkout.ts, not drawn.
- The 1/2-minute offsets apply only when dispatch is over 2 minutes. That holds for the seed data (minimum prep is 10), but not necessarily for other data.
- Rendering was checked on 24 Dec 2026 with the Mermaid build bundled in VS Code 1.151.1's built-in `mermaid-markdown-features` extension (the one its Markdown preview uses), in headless Chromium. Every diagram on this page parsed and rendered without errors. In a 700 px column the labels render at about 14 px, and at 900 px and wider at the full 16 px. GitHub uses its own Mermaid version, which was not checked.
