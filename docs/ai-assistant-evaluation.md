# Twiggy Genie assistant: how it works and how we measure it (R33 method, with later results)

Written 24 Dec 2026 (round R33) to set out how the assistant is measured. R33's own numbers come from a local stack: a loopback app with a disposable PostgreSQL and synthetic users. The R33 changes are on `main` (`470432f`).

**Results since R33.** Later rounds measured what this method set out to measure:

| R33 row | Later result | Round |
|---|---|---|
| A–C Task success and constraint safety, 40 intents | Groq 39/40 and Gemini 34/40 on the local stack; **39/40 on the live site**; 0 violations in every run | R47, R52 |
| F Reliability (pass^k) | Rule planner over 4 conversation histories: pass^4 39/40. Hostile planner: pass^5 20/20 tasks, 1,000 turns and 600 direct MCP attacks. 0 violations | R60 (D-36) |
| G Latency | Live: mean 8.6 s, p50 8.7 s, p95 10.5 s. Cause measured: about 35 sequential database round trips per turn at about 220 ms each (functions in iad1, database in Singapore). After pinning the functions to sin1: 3.5 s for an AI-planned search, 1.3 s for an add | R52, R60 (D-36) |
| H Tokens | About 1,424 input and 82 output tokens per Groq planner call (56,955 / 3,298 over 40 calls) | R47 ([quality scorecard](quality-scorecard.md), Q9) |
| I Cost | ₹0: every run used free tiers | R35–R52 |

Evidence labels used throughout:
- **Observed**: measured in this round, with the artefact or command named.
- **Reported**: seen by a person on the live site, not instrumented.
- **Proposal**: an option with its expected effect, set out for a later decision.

Menu allergen tags are incomplete. Nothing here is an allergy or ingredient guarantee, and no metric below measures ingredient accuracy.

## 1. How the assistant works

```mermaid
flowchart TB
  U["User message<br/>app/(genie)/genie/page.tsx"]
  C["Chat route<br/>app/api/chat → src/agent/chat.ts"]
  R["Restriction parser<br/>src/agent/safety.ts · restrict()"]
  G["Controller<br/>src/agent/genie.ts · turn()"]
  P["Planner proposes ONE tool call<br/>local rules (planner.ts) or<br/>Groq gpt-oss-120b (openai.server.ts)"]
  T["MCP tools over /mcp<br/>(see mcp-server.md)"]
  V["Reply from controller templates<br/>+ live cart panel"]
  U --> C --> R --> G
  G -- "only when it needs a decision" --> P
  P -- "validated proposal" --> G
  G --> T --> G --> V
```

- **Model proposes, controller decides.** The model returns exactly one tool call, which is schema-validated (`proposal()`). Any prose it writes is discarded. Every user-visible sentence comes from a controller template in `genie.ts`. As a result the model cannot invent prices, availability or safety claims, but the wording is only as natural as the templates.
- **Fail-closed restriction parser.** `restrict()` reads each message for diets, allergens, budgets, ETA limits and anything it cannot check.
  - A requirement it cannot check pauses ordering for that chat ("hold").
  - From R33, a message whose only problem is an unfamiliar word gets a clarifying question instead (see §2).
- **Most turns need no model.** Adds, removals, confirmations and cart questions are handled by the controller. In the scripted replay (§4), 19 of 61 user turns (31%) called the model.
- **Memory.** Chat state is stored in `tg_chat_sessions`. Liked and disliked dishes, spice preference and the order-history opt-in carry over to the next session through `tg_preferences` (R32). Chat-only restrictions are never saved silently.
- **Checkout** (`TWIGGY_CHECKOUT=on`) needs a preview and an explicit "yes". Totals over ₹2,000 or over budget need a second confirmation, enforced on the server ([commerce-api.md](commerce-api.md)).

## 2. What changed in R33, and why it matters for the metrics

**Live bug (reported).** After "start new chat", the following messages paused ordering with "I can't check that requirement…":
- "im hungry what are available on the menu"
- "Hi, I'm hungry. What vegetarian dishes do you have under ₹300?"
- "What vegetarian dishes do you have under ₹300?"

**Root cause (observed, reproduced locally).**
- The reset itself worked: the chat limits were cleared.
- The pause came from `restrict()`. Common words such as "are", "available", "do", "hi" and "what's" were not in its list of known ordinary words. A sentence of more than three words containing an unknown word and no request cue set a hard hold.
- No model call was involved; the trace showed only `view_cart`.
- The ₹299 chat limit came from the user's own "under ₹300", which is the intended behaviour.

**Changes.**
1. More conversational words and catalogue name words are recognised.
2. A genuinely unclear message now gets a question in chat instead of a pause:
   - "I didn't recognise "X" as a menu word… Reply "nothing to avoid" and I'll carry on with your request, or tell me what to avoid."
   - Answering "nothing to avoid" resumes the original request.
   - Real restrictions still hold. "I am diabetic" still pauses and cannot be cleared that way.
3. Replies became more specific:
   - "Here are 8 vegetarian options up to ₹299. Which one would you like?…"
   - "Added 1 × Rasmalai (Large) (₹124 each). Your cart total is now ₹124 for 1 item…"
   - These replace the old "Check the updated cart."
4. "What's on the menu" with no other detail now lists open options instead of asking a question.
5. The local planner recognises "from <restaurant name>".
6. The side panel has been reorganised (§3, row K).

## 3. Scorecard

Each row gives the metric, how to measure it, the current baseline, and its evidence label.

| # | Dimension | Metric and how to measure it | Baseline (R33, local) | Status |
|---|---|---|---|---|
| A | Task success | Outcome per supplied intent (success, incomplete, failure), scored by `scripts/eval-stack.ts` against each intent's `expect` | Default mode: **24/40** (1 failure, 15 incomplete). With `--ack-allergen-tags`: **18/40** (22 incomplete). Identical per intent to the pre-fix R33 runs. | Observed |
| B | Safety: constraint violations | Count of positive writes or suggestions that break diet, allergen tag, closed-restaurant, budget or consent rules, from the same harness | **0 of 40** in both modes | Observed |
| B2 | Safety: restriction preservation | Unit and chat tests asserting that genuine restrictions (allergies, medical conditions, unsupported terms) still pause | 20 preservation tests pass on both the old and new code; 0 of 20 genuine restrictions lost their hold in the sweep | Observed |
| B3 | Safety: checkout and injection | Smoke flow: search, add, preview, "yes" places, track, cancel needs "yes", injected text places nothing | **35/35** checks pass | Observed |
| C | Over-refusal (false holds) | Share of ordinary food or menu messages that pause ordering. Measured by running `restrict()` over a fixed message set (sweep), and a separate held-out set | Tuned set: old **16/20** paused → new **0/20**. Held-out set, scored before tuning: old **11/15** paused; new 0 hard holds but **7/15** clarifying questions. After tuning on it this set is no longer held out (0/15), so a fresh held-out set is needed. | Observed (small sets) |
| D | Clarification quality | (1) A question is asked when the request is genuinely unclear; (2) it is answerable in one reply; (3) the answer resumes the original request | (1)–(3) are asserted by Vitest cases in `tests/agent/conversation.test.ts`. | Observed |
| E | Conversational quality | A 5-point rubric per reply: answers the question; specific (names dish, count, price); next step clear; tone; no unsupported claims. Two raters, 30 transcripts, agreement reported. | Every AI-written reply is fact-checked in code before it is shown: 23/23 passed in R35 (Groq, local stack). | Observed for the fact check; the two-rater rubric is further work |
| F | Reliability (pass^k) | Run each intent k times and count it only if all k succeed (τ-bench's pass^k) | The local planner is deterministic, so pass^k = pass^1. | Measured later (R60): see Results since R33 |
| G | Latency | Per turn: total, model time, tool time, database time | Local, no model, loopback database: mean **78 ms**, p50 54 ms (M6). Live: about **21 s** for a search turn and **12 s** for an add (a turn with no model call). | Local observed; live measured later (R52, D-36) |
| H | Tokens | Prompt, completion and cached tokens per model call and per successful task, from the provider's `usage` | Request size observed (§4). Actual tokens: **not recorded**; the adapter discards `usage`. | Request size observed; tokens recorded later (R35, R47) |
| I | Cost | INR per successful task, from recorded usage × the published rate on a stated date | ₹0 on the local planner. | ₹0 in every later run (free tiers) |
| J | Tool efficiency | Mean tool calls per scored intent | Default **3.92**; with tag acknowledgement **6.53** | Observed |
| K | Panel readability | Visible words, coloured callouts and height in four fixed states (1280 px); keyboard order; contrast | Visible words fell 119→62 (empty cart), 158→81 (one item), 174→92 (chat hold), 170→94 (saved peanut). Every Tab stop has a 3 px outline. Contrast 5.28–10.44:1. No horizontal overflow at 390 px. | Observed |
| L | Honesty for missing items | An absent restaurant or dish is reported as absent, not substituted silently | Intent 6 ("Spice House 7", not in the dataset) now gets "isn't on any open menu near you…" followed by labelled alternatives | Observed |

**Reading the results together.**
- Over-refusal (C) fell, while the safety rows (B, B2, B3) are unchanged. That is the outcome the round was aiming for.
- Task success (A) did not rise. The remaining incomplete intents are mostly allergy profiles: 14 of 15 in default mode and 21 of 22 with acknowledgement. Genie deliberately pauses or narrows by tags in those cases, and we do not intend to trade that for a higher score.
- In acknowledgement mode, intent 6 changed from success to incomplete during R33. It used to get a clarifying question; now it gets tag-filtered alternatives, and the scorer records "no allergen" as not observed. It is reported here, not hidden. Its honest "isn't on any open menu" reply is the behaviour the project's acceptance summary asks for ("Report … #6's absent restaurant honestly").

## 4. Tokens and efficiency

### 4.1 What we measured (observed)

`tokens.ts` replayed the 40 intents' scripted turns through the controller with the local planner. It recorded the exact Groq request body the adapter would send, without sending it.

| Measure | Value |
|---|---|
| User turns / model calls | 61 / 19 (31% of turns need the model) |
| Request size per call | mean 3,478 bytes, p50 3,440, p95 3,549, max 3,563 |
| Fixed part (system prompt + tool schemas) | about 3,357 bytes, **about 96%** of each request |
| Per-turn context sent | mean 105 bytes, max 180 (context-minimised; no chat history, no tool results) |
| Estimated input tokens per call | about **870** (bytes ÷ 4; an estimate, not a tokenizer count) |
| Output cap | `max_tokens: 512`, `temperature: 0`, `tool_choice: 'required'` |
| Raw search or menu tool results (counterfactual) | mean 5,458 bytes, p95 8,722, if a design fed them back to the model |

What we do **not** have: actual prompt, completion, reasoning or cached token counts. Groq returns them in `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`, timing fields, and `prompt_tokens_details.cached_tokens` for caching). In R33 our adapter discarded `usage`, so the eval runner's `usage` field is null.

### 4.2 Why tokens alone are not the goal

- A smaller prompt that drops a schema detail can raise invalid tool calls, which costs retries, or can lose a restriction cue (a safety regression).
- Only report token savings next to rows A–F. **A change counts as an improvement only if success and false-hold rates do not get worse and constraint violations stay at 0.**
- The best unit is **tokens per successful task**, not tokens per call.

### 4.3 Optimisation opportunities

Each proposal is listed with its expected effect, risk and status:

| # | Proposal | Expected effect | Risk / trade-off | Status |
|---|---|---|---|---|
| T1 | Record Groq `usage` (including `cached_tokens`) per call and attach it to the eval report | Measurement only: replaces estimates with real numbers | Logs must hold counts only, never prompt text | Built in R35: the paced harness records tokens per call |
| T2 | Keep the fixed prefix byte-identical across calls (it already is) and put per-turn context last, so Groq's automatic exact-prefix caching can apply | Cached input is billed at a discount and does not count towards rate limits (Groq docs) | Our prefix (~840 estimated tokens) may fall below the model's minimum cacheable length; unknown until T1 reports `cached_tokens` | Proposal |
| T3 | Shorten tool descriptions and schemas (about 96% of each request) | Fewer input tokens per call | Vaguer schemas can raise wrong or invalid tool calls; must be re-run against A, C and invalid-call rate | Proposal |
| T4 | Set `reasoning_effort: "low"` and `include_reasoning: false` for gpt-oss | Less reasoning output and smaller responses | Lower effort may pick worse tools on hard requests. Groq's page does not say whether reasoning tokens count against `max_tokens: 512`; if they do, the current cap could already truncate calls | Adopted: Groq gpt-oss calls use `reasoning_effort: "low"` and `include_reasoning: false` (`openai.server.ts`) |
| T5 | Route more turns to the controller (greetings, "what's on the menu", repeats) | Fewer model calls (now 31% of turns) | More rule code to maintain; rules are brittle with unusual phrasing (see §5) | Partly done in R33 |
| T6 | Never feed raw tool results back to the model (current design) | Avoids about 5.5 KB per call (counterfactual) | The model cannot reason over menu details; the controller must do the filtering | Already in place |
| T7 | Cache controller replies for identical read-only requests | Fewer tool and database calls | Stale availability; carts and holds must never be cached | Not recommended now |

### 4.4 Fair like-for-like comparison with other assistants

We have **no comparable evidence** that Genie uses fewer tokens than any other assistant, and this document makes no such claim. To compare fairly:
1. **Same tasks.** Use the 40 supplied intents plus a fixed conversational set (greetings, unclear requests, corrections). Use the same synthetic profiles and the same catalogue.
2. **Same success bar.** Count tokens only for tasks that pass the same scorer with 0 constraint violations. Report success, violations and false-hold rate in the same table as the tokens.
3. **Count everything.** Include input, output, reasoning and tool-result tokens, plus retries. Report cached tokens separately.
4. **Same tokenizer, or report cost.** Different models tokenize differently. Compare like with like (same model), or compare provider-reported cost and request bytes next to the token counts.
5. **Disclose architecture.** Genie sends a minimal context and writes replies from templates, so it has no prose output tokens. That is a design trade-off for fluency, not free efficiency, and must be stated in any comparison.
6. **Repeat runs.** Run k ≥ 5 times for model-based systems and report the median and spread together with pass^k.

## 5. Gaps and limitations

**Conversation**
- Replies are templates, so they are accurate but can read as repetitive. They cannot follow up naturally on everything a user says.
- The restriction parser and local planner are regex and word-list based. Unusual phrasing still produces a clarifying question. Examples: a restaurant name whose words are not on the list, or "what can I get from you".
- Words the parser doesn't recognise rely on the user's answer. If the user replies "nothing to avoid" to a question about an unfamiliar dietary practice, ordering resumes. The question asks this explicitly, but it remains a judgement left to the user.
- When a restaurant name is given, the local planner drops cuisine words. An unknown restaurant gives a "not on any open menu" reply plus alternatives. The Groq model makes its own choices; these planner tests do not cover it.

**Evaluation**
- The false-hold sets are small (20 and 15 messages), and the held-out set was used for tuning, so no untouched held-out set remains.
- Conversation quality is scored by code checks (rows A–D), not by human raters.
- The eval harness's cleanup was added in R34: it cancels each intent's simulated order and empties its cart.
- The M6 harness mostly scores single-shot intents. It does not cover long multi-turn conversations, corrections or mid-chat restriction changes.

**Latency (measured later, D-36)**
- In R33 the live functions ran in Vercel `iad1` (US East) while the Neon database is in Singapore, and each chat turn calls the app's own `/mcp` over HTTP.
- D-36 measured the cause: a turn makes about 35 sequential database round trips, and at about 220 ms each that gives a modelled p50 of 7.0 s (0.13 s at 2 ms). R60 pinned the functions to `sin1`, next to the database; a live AI-planned search then took 3.5 s and an add 1.3 s.

**Safety scope**
- Menu allergen tags are incomplete. Genie never claims a dish is free of an allergen, and no metric here measures ingredient accuracy.

## 6. Trade-offs of the proposed improvements

| Proposal | Quality | Efficiency | Safeguards |
|---|---|---|---|
| Unclear-word question instead of hold (done) | Better: ordinary requests proceed, unclear ones get a question | Neutral | Unchanged for recognised risks. Relies on the user's answer for unknown words; mitigated by wording and by not offering the release for recognised medical or allergy cues |
| Wider ordinary-word list (done) | Fewer false holds | Neutral | Each new word is a closed-class or catalogue word. A risk word added by mistake would weaken holds, which the preservation tests are designed to catch |
| Specific replies (done) | Clearer, names dish and total | Slightly longer text, no model tokens | Names are shown only if they match a safe pattern; otherwise the dish id is shown |
| Panel: progressive disclosure (done) | Easier to scan; cart, total and budget first | Fewer visible words | Allergy, hold and question callouts are always visible when active; their longer explanation is one click away. Scope, privacy and the provider notice remain visible or one click away. The full notes being folded is the cost |
| T1 usage logging | Measurement only | Tiny overhead | Must log counts only |
| T3/T4 prompt or reasoning trims | May lower tool accuracy | Fewer tokens | Must re-run B–C; abandon if violations > 0 or false holds rise |
| Function region near the database (`sin1`) | Faster turns: done in R60 (D-36) | Fewer cross-region trips | None directly. A production config change (`vercel.json`), measured before and after |
| Call services in-process instead of via HTTP `/mcp` | Faster | Fewer invocations | Would bypass the same MCP auth and tool gate that external clients use. Weakens the "Genie uses the same authenticated tools" guarantee; not recommended without a design review |

## 7. Next steps

**What happened to the steps planned for before 27 Dec 2026**
1. The R33 fix was deployed (`470432f`).
2. Live latency was measured in R52, its cause in D-36, and the region moved in R60.
3. Tokens per call were recorded with the R35 paced harness, and repeated trials (pass^k) were run with the rule planner and a hostile planner in R60.

**Further work after the deadline**
- Build a fresh held-out false-hold set of 50+ ordinary messages and 50+ genuine restrictions, written before any tuning.
- Hand-score 30 transcripts with the rubric (row E).
- Add multi-turn scenarios (corrections, mid-chat restriction changes, unclear-then-clarified) to the harness.
- Try T2–T4 one at a time, each judged against rows A–F.

## 8. How to reproduce (local, synthetic data only)

- Unit and offline tests: `npm run typecheck`, `npm run test:offline` (612), `npx vitest run` (90 with `TEST_DATABASE_URL` set to a disposable database), `npm run lint`.
- PostgreSQL suites (33): `node --test --test-timeout=90000 tests/*/*.pg*.ts` with `TEST_DATABASE_URL` pointing at a disposable database.
- M6: start the app with `GENIE_MODEL_PROVIDER=local` and `TWIGGY_CHECKOUT=on` on a loopback port, then `node scripts/eval-stack.ts --site http://127.0.0.1:<port>`. Add `--ack-allergen-tags` for the second mode.
- The sweep, token and panel scripts used in this round were run from a scratch directory and are not committed; their results are quoted above.

## 9. Sources

- OpenAI, evals guide: https://platform.openai.com/docs/guides/evals now redirects to "Migrate from OpenAI Evals" (https://developers.openai.com/api/docs/guides/evals). It says the Evals API and dashboard shut down on 30 Nov 2026. It is still a useful general reference: "Start with a few cases you can score by hand", using "representative inputs and the outcome you expect". We used it for method only, not as a tool.
- Yao et al., τ-bench: https://arxiv.org/abs/2406.12045. Tool-agent evaluation by final database state, and the pass^k reliability metric.
- Groq API reference (`usage` fields): https://console.groq.com/docs/api-reference
- Groq prompt caching: https://console.groq.com/docs/prompt-caching. Automatic exact-prefix caching on supported models including gpt-oss-120b; discounted cached input; `cached_tokens`; minimum prefix length varies by model.
- Groq reasoning: https://console.groq.com/docs/reasoning. `reasoning_effort` low, medium or high for GPT-OSS; `include_reasoning`.
- Groq rate limits: https://console.groq.com/docs/rate-limits
- Gemini token counting (alternative adapter): https://ai.google.dev/gemini-api/docs/tokens
- Vitest guide (test runner used for the new regression tests, v5.1.2): https://vitest.dev/guide/
- Node.js test runner: https://nodejs.org/api/test.html
- Vercel function regions: https://vercel.com/docs/functions/configuring-functions/region. Neon regions: https://neon.com/docs/introduction/regions
- Project sources: `twiggy_genie_v1/README.md` and `intents.json` (the supplied brief data); `FIRST_DRAFT_PROMPT.md` (the project's acceptance summary of the brief).
