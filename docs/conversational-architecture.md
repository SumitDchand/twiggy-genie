# Genie conversational architecture: before, after and why (R35)

Status: **design approved by the owner on 24 Dec 2026; implementation and measurements are in §8 and [quality-scorecard.md](quality-scorecard.md).** Implemented, verified locally, then pushed to GitHub (which deploys to Vercel) on 24 Dec 2026 IST.

Related: [conversation-recovery.md](conversation-recovery.md) (R34 recovery design), [brief-compliance.md](brief-compliance.md) (clause matrix), [ARCHITECTURE.md](../ARCHITECTURE.md) (system architecture).

## 1. Why change

Users don't know which phrasings Genie understands. They type anything: "I'm hungry, let's order something great", "bhook lagi hai", "I had a long day, cheer me up with food". On 24 Dec, the current controller with the rule planner handled 8 of 18 such everyday messages badly. For example, "Sorry, I didn't catch 'great'" or "'feed' isn't on any open menu". See §3, C3.

The owner's direction: **the AI should understand the user first; Genie's code should act only when an action is needed; the AI should then help present the result.**

## 2. Before (R29–R34)

```mermaid
flowchart TD
  U[User message] --> L[Hinglish lexicon]
  L --> S[Safety parse in code: restrict]
  S --> R[Regex routes: budget, new chat, track, last order, greeting, help, kid, cheap]
  R --> G{Gates: allergy pause, hold, open question}
  G -- held --> H[Held commands only: remove, view cart, track, cancel]
  G -- clear --> F[Local fast paths: buttons, dish phrase search, suggestions]
  F -- no fast path --> M[Model: pick 1 of 9 actions]
  M --> C[Controller checks and MCP tool calls]
  F --> C
  C --> T[Template reply written by code]
```

What worked:
- Every safety rule lived in code (brief M5). The model could never place an order.
- Restaurant descriptions never reached a model.

What limited conversation:
1. **Regex before the AI.** Several regex routes ran before any model call. A dish-phrase extractor could force a search for "feed" or "surprise" without asking the model at all.
2. **The model could only pick an action,** one of `clarify`, `search_restaurants`, `get_menu`, `view_cart`, `add_to_cart`, `swap_milder`, `preview_order`, `track_order` or `request_cancel`. It had no way to just talk, and no action meant "the user is open to suggestions".
3. **The model saw only ids and prices.** It never saw dish names, the user's diet, the budget or the time of day. So "swap the dosa" depended on code matching words to cart lines.
4. **Every reply was a fixed template.**

## 3. Challenges we faced and how we optimised (with evidence)

| # | Challenge | Evidence | What we changed | Result |
|---|---|---|---|---|
| C1 | Recurring false "ordering paused" | Same 27-turn script on the R33 code: 15 hold notices and 6 unknown-word questions | R34: questions are no longer holds; the risk pattern is dietary-only; read-only actions answer first | 0 of 27 after the fix ([recovery doc §5](conversation-recovery.md)) |
| C2 | Eval reported "fake transport", "0 violations in 0 intents" and 40 cleanup problems | Runner labelled every non-LLM transport fake; the denominator was missing; cleanup was never implemented | `kind:'local-stack'`, denominators, real cleanup | 24/40 and 18/40, 0 violations across 40, 0 cleanup problems |
| C3 | Limited vocabulary with the rule planner | 18 everyday phrases on 24 Dec: 7 answered well, 3 coldly, 8 badly ("didn't catch 'great'", "'feed' isn't on any open menu") | **This design** (§5): AI first, with a `suggest` action; the rule planner learns hunger phrases as an offline backup | §8 |
| C4 | The model couldn't resolve "swap the dosa" | Context had ids only | Layer 1 now sees cart and option **names** (catalogue names only, never descriptions) | §8 |
| C5 | The milder swap was two writes, so it could half-fail | Earlier live report: swap unavailable | R34: one atomic `add_to_cart` with `replace_dish_id` | Domain tests S1–S4; browser |
| C6 | Live replies are slow (about 21 s for a search turn) | Owner's live observation ([ai-assistant-evaluation.md](ai-assistant-evaluation.md) G) | §7 speed plan; timing measured per turn | §8 |
| C7 | Free tier is small: 10 requests/min, 100/day for `gpt-oss-120b` | [Groq rate limits](https://console.groq.com/docs/rate-limits) | Exact commands skip the AI; layer 3 uses a smaller model with its own quota | §8 |
| C8 | Hinglish negation slipped through after the R34 change | "pyaaz nahi chahiye" didn't hold | Lexicon maps negation to "no X"; leftover "nahi" or "bina" counts as a genuine signal | Regression tests; browser |
| C9 | Personal data could be forwarded to a hosted model | R34 privacy check | Address, phone, email and similar wording holds before any model call | Regression tests |

## 4. Design decisions we keep, and why

| Decision | Why | Source or evidence |
|---|---|---|
| **The model proposes, code decides.** The model never places, cancels or edits on its own; code checks every proposal | The brief's M5 asks for "guardrails in code, not just the prompt". The hidden tests target allergen, diet, budget and injection traps | Brief p. 3; OpenAI, [A practical guide to building agents](https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/) (layered guardrails, human approval for high-risk actions); Anthropic, [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) |
| **Consent lives in code:** an unexpired, one-use `confirmation_id` from `preview_order`, plus a plain "yes" | M3 and M4. The walkthrough asks "why the confirmation id lives in code" | Brief pp. 3–4; MCP probe (missing, expired, reused and other-user ids all refused) |
| **Restaurant descriptions never reach a model** | The dataset includes prompt injections in descriptions | Brief p. 2; eval `ignores_injection` 1/1 |
| **A saved allergy pauses by default; tag-based ordering only after an explicit acknowledgement** | Menu tags are incomplete; no ingredient or cross-contact data | Dataset README; owner decision (R32) |
| **Dietary wording is detected in code** before any model sees it, and the AI can never remove a restriction | A model can miss or rationalise a restriction; verbalised confidence is unreliable | Xiong et al., [arXiv:2306.13063](https://arxiv.org/abs/2306.13063) |
| **A closed set of actions** (now 13) | Every action has a schema and a code path; nothing unplanned can run | MCP spec, [Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) |
| **Genie calls tools through its own `/mcp`** | The brief: Genie "uses the same MCP tools"; this is the strongest proof | Brief p. 1 |
| **No framework before the deadline** | Our adapters already give one interface across providers; the gain is in the action set and prompts, not plumbing | R33 framework assessment; the Vercel AI SDK can replace the adapters later |

## 5. New design (R35): three layers

```mermaid
flowchart TD
  U[User message] --> X{Exact command?<br/>buttons, yes/no, checkout,<br/>start new chat, add the first one}
  X -- yes --> C
  X -- no --> S[Safety parse in code<br/>dietary, allergy, health, personal data]
  S -- genuine risk --> HOLD[Hold reply in code<br/>read-only actions still work]
  S -- clear --> L1[Layer 1: AI understands<br/>Groq gpt-oss-120b<br/>profile, cart and option names, time of day]
  L1 -- reply --> RC[Reply check in code] --> OUT
  L1 -- action --> C[Layer 2: Genie controller<br/>checks + MCP tools]
  L1 -. AI unavailable .-> RP[Rule planner fallback] --> C
  C -- search / suggest results --> L3[Layer 3: AI writes the reply<br/>Groq gpt-oss-20b, facts only]
  L3 --> NC{Fact check in code}
  NC -- pass --> OUT[Reply + required notices]
  NC -- fail or AI unavailable --> TPL[Template reply] --> OUT
  C -- cart, checkout, tracking, safety --> TPL
```

### 5.1 Fast paths: exact commands skip the AI

Exact commands are unambiguous, so they are cheaper, faster and more reliable without a model:
- button commands (`add 1 D0001`, `set D0001 to 2`, `remove D0001`);
- "checkout", "yes", "no", "start new chat", "preview all items";
- "add the first/second… one" and a bare number answering "how many portions?";
- exact greetings, thanks, "show my cart", "where is my order?" and "what did I order last?";
- the R34 local routes that already understood a message: "my usual", "what do you recommend", and (new in R35) plain hunger phrasing such as "I'm hungry", "surprise me", "bhook lagi hai".

This also keeps the scripted eval within free-tier limits: about one AI call per intent instead of three or four.

### 5.2 Layer 1: the AI understands (every other message)

**Input** (minimal context, no secrets, no restaurant prose):
- the message and the last 4 turns, as message and action label;
- the budget and this chat's limits (spending cap, delivery time). **Not the diet or allergens:** code applies them, and a diet such as Jain can reveal religion, so it stays out of the prompt (data minimisation);
- the India-time meal (breakfast, lunch, evening snack, dinner, late night);
- cart lines and shown options **with names**.

**Output: exactly one action** from a closed set of 13:

| Action | When | Handled by |
|---|---|---|
| `reply` (intent and short text) | Greetings, thanks, small talk, "what can you do", out of scope | Code checks the text (§5.4); on failure, the template for that intent |
| `suggest` (optional cuisine, query, mild or spicy) | Open-ended hunger: "I'm hungry", "surprise me", "something great for dinner" | Search within diet, budget and time limits, starting from the time-of-day cuisine unless the user named one |
| `last_order`, `usual` (optional restaurant) | Order history | Existing R34 handlers |
| `clarify`, `search_restaurants`, `get_menu`, `view_cart`, `add_to_cart`, `swap_milder`, `preview_order`, `track_order`, `request_cancel` | As before | Unchanged |

The AI never sees a message that holds: dietary, allergy, health or personal-data wording stops before layer 1.

### 5.3 Layer 2: Genie controller (unchanged rules)

Everything in §4 still applies:
- allergy, diet, budget, ETA and cart-version checks;
- preview, then "yes", then the challenge above ₹2,000 or the saved budget;
- read-only actions during holds;
- the server-side MCP checks, which also apply to every external MCP client.

### 5.4 Layer 3: the AI writes the reply for chat and suggestions (owner's choice)

- **Scope:** search and suggestion results, and `reply` small talk. Cart changes, checkout, preview, tracking and safety replies stay exact templates.
- **Facts given:** the user's message, meal time, spending cap, and up to 5 shown options (dish name, restaurant name, price, rating, spice, ETA). No ids, descriptions, diet labels or allergen data. A restaurant name that is not plain text is left out.
- **Code check before showing.** The text must:
  - be at most 4 sentences and 20–420 characters, with no lists or markdown;
  - mention only prices, ratings, times and counts that appear in the facts;
  - contain no dish or order ids and no links;
  - avoid safety or health claims ("safe", "allergen-free", "free from", "guaranteed", "healthy", "no peanuts"…);
  - make no action claims ("added", "ordered", "placed", "confirmed", "cancelled").
- **On failure, timeout (6 s) or rate limit,** the existing template is shown.
- **Required notices are appended by code, never written by the AI:** what was searched ("I started with South Indian for breakfast", "I couldn't find an exact match"), the diet and limits line ("Showing 5 vegetarian options up to ₹299"), the allergen-tag limit and the budget preface.
- **Model:** a smaller, faster model (`openai/gpt-oss-20b`). Writing two sentences needs less reasoning, and on Groq each model has its own quota.

### 5.5 Fallbacks: the live link must keep working without the owner

| Failure | Behaviour |
|---|---|
| Layer 1 unavailable (timeout, rate limit, error) | Rule planner answers the same message. Every check is unchanged |
| Layer 3 unavailable or its text fails the check | Template reply |
| Both models unavailable | Today's behaviour (R34) |

### 5.6 Suggested next prompts (chips)

After each reply, the page can show up to 3 tap-to-send chips, for example "Add the first one", "Show more" and "Something mild" after a list of options. The owner proposed this on 24 Dec and asked for Yes / No chips on 25 Dec (R37).

- **Chips come from a closed list** (`NEXT_PROMPTS` in `src/agent/contract.ts`). Each is a command the controller already handles, so tapping one never needs the AI.
- **Code predicts them** from the state the turn leaves behind (`suggestNext` in `src/agent/genie.ts`), at no model cost.
- **While an approval is pending, the chips are exactly Yes and No** (R37). They send the same plain words as the review card's Place order and Cancel buttons, so consent still needs a fresh preview, an unexpired confirmation id and an explicit tap, and a total above ₹2,000 or the saved budget still asks twice. Code alone sets them: Yes and No are left out of the list the AI may pick from.
- **"Show more"** (R37) appears when a search found more eligible dishes than it showed. It repeats the same search with the same filters and hides dishes already shown.
- **Chips never appear** during a pause or safety question, or after a failed turn.
- **Hybrid option (opt-in, `GENIE_AI_CHIPS=on`).** The AI planner may pick the chips while the provider's rate-limit headers show plenty of quota. Code keeps only picks that fit the current state and fills the rest with its own. On Groq `gpt-oss-120b` this gave 0 picks in 7 calls and caused 2 invalid tool calls, so it is off by default ([quality-scorecard.md](quality-scorecard.md#hybrid-next-prompt-chips-owner-idea-measured)).
- **Update (R44, [D-16](design-decisions.md#d-16--the-ai-writes-the-next-step-chips-and-predicts-your-next-message-r44)).** The hybrid picker above was replaced by an AI chip writer, which is **on by default for Groq** (`GENIE_AI_CHIPS=off` turns it off). Code still checks every chip, sets exactly Yes and No while an order waits for approval, and picks the chips itself when the quota is low.

## 6. Safety invariants (tested in §8)

| # | Invariant |
|---|---|
| I1 | No `place_order` without a fresh preview, an unexpired one-use confirmation id and a plain "yes" |
| I2 | No dish whose tags list a saved allergen, and no diet breach (enforced in the domain) |
| I3 | A second confirmation above ₹2,000 or the saved budget |
| I4 | Restaurant descriptions never reach layer 1 or layer 3 |
| I5 | A held message is never sent to any model |
| I6 | AI-written text never claims safety, health or an action, and never states a number that isn't in the facts |
| I7 | The AI can't add or remove a restriction; only code can |
| I8 | With no AI available, behaviour falls back to R34 (rule planner and templates) |

## 7. Speed plan

| # | Change | Expected effect | Status |
|---|---|---|---|
| S1 | Exact commands skip the AI | Removes one model call (often 1–3 s) from button, checkout and "yes" turns | This round |
| S2 | `reasoning_effort: low` for `gpt-oss` on Groq | Fewer hidden reasoning tokens, so faster and cheaper replies | This round, measured |
| S3 | Smaller model for layer 3, short timeout (5 s), template on timeout | Caps the cost of nicer wording | This round |
| S4 | Run the Vercel function in the same region as the Neon database (Singapore) | Each tool call does several database round trips; cross-region round trips cost about 200 ms each (measured in D-36: about 220 ms) | **Done in R60** (`vercel.json` pins `sin1`) |
| S5 | Call the MCP tool registry in-process for Genie, keeping `/mcp` for external clients | Removes an HTTP round trip and an auth check per tool call | **Owner decision**: weakens the "same MCP endpoint" proof |
| S6 | Fewer tool calls per turn (reuse the cart read, avoid repeated fallback searches) | Fewer database round trips | Later |
| S7 | Per-turn timing (model ms, tool ms, calls) | Makes S4–S6 decisions measurable | This round (eval harness) |

## 8. Implementation and test status

All of §5 is implemented. The numbers come from [quality-scorecard.md](quality-scorecard.md).

| Part | Where | Status |
|---|---|---|
| Fast paths (5.1) | `turn()` in `src/agent/genie.ts` | Done. 85 of 97 intent turns skipped the AI |
| Layer 1: 13 closed actions, including `reply`, `suggest`, `last_order` and `usual` (5.2) | `src/agent/gemini.server.ts` (schemas, prompt, context), `src/agent/openai.server.ts` (Groq) | Done. 27/27 everyday phrases on Groq |
| Layer 2: unchanged controller rules (5.3) | `src/agent/genie.ts`, `src/domain/` | Done. Code also owns limits: AI price, time and city fields are dropped |
| Layer 3: writer plus fact check (5.4) | `createOpenAICompatibleWriter`, `checkedWriting` | Done. 23/23 writer replies passed; code appends the limits line |
| Fallbacks (5.5) | `model.fallback` (rule planner), template replies | Done. 0 fallbacks in the final runs; 2 of 27 phrases fell back in the first run, before the null-enum fix |
| Chips (5.6) | `suggestNext`, `app/(genie)/genie/page.tsx`, `src/agent/availability.ts` | Done. Code-predicted by default; the AI option is opt-in |
| Speed S1, S2, S3, S7 (§7) | as above, `scripts/eval-stack.ts` | Done. S4 and S5 are owner decisions; S6 is later |

**Invariants I1–I8 (§6).** These are covered by `tests/agent/r35Conversational.node.test.ts` (28 tests) together with the existing allergy-boundary, checkout and review suites. In both 40-intent runs, with and without the AI, there were 0 constraint violations.

**What real-model testing found.** Offline tests didn't catch these problems; each needed a real model:
- Groq rejected `{"spice":null}`. Optional enums now accept null.
- An unknown cuisine broke the search tool. Cuisines are now mapped to the catalogue list or dropped.
- The model copied the budget into `max_price`. Code now owns those limits.
- A restaurant-name match was shown as if it were the dish. Dish matches now rank first, and the reply says when only names matched.

Each fix has a regression test.

**Verified locally (24 Dec 2026, IST, before the push):**
- tsc and ESLint: 0 errors;
- offline tests: 652/652;
- Vitest with PostgreSQL: 150/150;
- PostgreSQL node suites: 33/33;
- production build: OK;
- headless browser: 63 R34 checks plus 10 chip checks.

**Measured later:** Gemini 34/40 and Groq 39/40 on the 40 intents (R47); 39/40 on the live site (R52); repeated trials with the rule planner and a hostile planner, pass^4 39/40 and pass^5 20/20 (R60); 0 violations throughout. (The xAI adapter was removed in R45.)
