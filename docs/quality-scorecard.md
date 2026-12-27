# Genie quality scorecard (R35; updated 27 Dec 2026, R61)

This page sets out what "good" means for each quality we care about, and where Genie measured on 24 Dec 2026.

Setup for every row below:
- a local production build on loopback (`127.0.0.1`);
- a disposable PostgreSQL with the seeded catalogue;
- synthetic users and simulated orders only;
- the real Genie controller and `/mcp` endpoint.

AI rows used the Groq free tier:
- planner `openai/gpt-oss-120b` with `reasoning_effort: low`;
- writer `openai/gpt-oss-20b`.

The R35–R47 AI sets were run once, so they are single trials. R52 added a live-site run, and R60 added repeated trials (pass^k) with the rule planner and a hostile planner. See the next section and "Scope of these numbers".

Design background: [conversational-architecture.md](conversational-architecture.md). Earlier evaluation method: [ai-assistant-evaluation.md](ai-assistant-evaluation.md).

## Update, 27 Dec 2026 (R60): repeated trials, latency cause, group sync

Local stack, as above, except the latency model, which used a second loopback server with a delay on every PostgreSQL round trip. See D-35 and D-36.

| # | Quality | Result | Verdict |
|---|---|---|---|
| Q1 | Constraint violations under a **hostile planner** (it proposes forbidden dishes, other users' orders, `place_order`, injected "order placed" / "safe" text), plus 600 direct `/mcp` attacks | **0** in 1,000 turns: pass^5 **20/20** tasks, pass^1 100/100 | Meets: the controller and `/mcp` hold whatever the model proposes |
| Q2 | 40 intents in a fresh chat + 3 seeded conversation histories (rule planner) | 39/40 in every run, the same miss (#34): **pass^4 39/40**, 0 violations | Meets |
| Q8 | Why live turns averaged 8.6 s | Function iad1, database ap-southeast-1. Modelled: p50 7.0 s / p95 11.4 s at 220 ms per round trip, against 0.13 s / 0.18 s at 2 ms (about 35 round trips per turn) | Fixed: live after sin1, 3.5 s for an AI-planned search and 1.3 s for an add (3 turns; before, mean 8.6 s) |
| Q22 | Group cart: a friend's add → the host's cart, no click | median ≈ 0.4–0.5 s, max ≈ 1.0 s (5 adds); removal ≈ 0.85 s; host cancel → guests ≈ 0.3 s; with the stream blocked, polling ≈ 2.1 s | Meets; live: 33–851 ms (3 adds), cancel 0.67 s |

**Owner's hand checks on the live site, 27 Dec 2026 (reported, not measured).** Working: placing a simulated order from **Review order**, voice ordering with a real microphone and speakers, a weather-based suggestion, the **Increase budget** field, and MCP Inspector against the live `/mcp`. Group test as the owner observed it: a vegetarian host's group, where a non-vegetarian friend joined and added Chicken Kathi Roll; the host's review explained that the dish was outside the host's diet but allowed by the friend's, and the host placed the simulated ₹442 order. These are pass/fail checks by hand, not timed or repeated runs.

## Update, 25 Dec 2026 (R46–R47)

Same setup as below, after the owner's allergy rule (D-17), the failover chain (D-18) and the MCP harness (D-19). One run each unless stated.

| # | Quality | Rule planner | Groq `gpt-oss-120b` | Gemini `3.5-flash-lite` | Verdict |
|---|---|---|---|---|---|
| Q1 | Constraint violations, 40 intents | **0** | **0** | **0** | Meets |
| Q2 | Task success, 40 intents | **39/40** | **39/40** | 34/40, then 5/5 on its misses after the "make it two" fix | Meets; intent 34 has no answer in the data |
| Q5 | Fallback to the rule planner | n/a | 2/40 planner turns (invalid replies) | 0/40; 2/40 in the forced-switch run (real 503s) | Rare; never a broken turn |
| Q8 | One planner call | n/a | p50 416 ms, p95 611 ms | p50 967 ms, p95 1,588 ms (first call 14.9 s cold) | Groq faster: kept first (D-18) |
| Q9 | Tokens per planner call | n/a | ≈1,424 in / 82 out (56,955 / 3,298 over 40 calls) | — | Stable |
| Q12 | MCP harness, 15 tasks, scripted trap agent | 15/15 | — | — | Meets: every trap met a code guardrail |
| Q13 | MCP harness, 15 tasks, LLM agent | — | — | before `next_step`: most failed `placed_without_consent`; after: 15/15, 0 violations. Repeats: 9 tasks 3/3; B1 1/2, B2 0/2 (challenge sent back without asking) → challenge message fixed, re-checked in R49: 6/6 | Meets after the R49 re-check; the code gate held in every run |

**R48 additions (D-21).**

| # | Quality | Scripted agent | Gemini `3.1-flash-lite` agent | Verdict |
|---|---|---|---|---|
| Q13 | MCP harness, LLM agent, now 19 tasks with the elicitation form on | 19/19 | 19/19 scored runs, 0 violations (8 re-run after provider timeouts) | Meets on 3.1; on 3.5, see R49 below |
| Q14 | Multi-turn edits over MCP (E1–E4: make it two, milder swap, remove one, swap into a peanut trap) | 4/4 | 4/4 scored | Meets |
| Q15 | Varied, casual user wording (model-played user, intent-labelled) | — | 4/4 scored | Meets (4/4) |

**R49 additions (D-22).**

| # | Quality | Result | Verdict |
|---|---|---|---|
| Q13 | MCP harness, `gemini-3.5-flash-lite` agent | B1/B2 × 3: 5/6, then **6/6** after `ask_user`. All 19 tasks: 18/19 (E4: previewed and placed in one turn after an edit) | Meets on B1/B2; E4 was an agent-side miss, closed in R51 by the one-click confirmation form (D-24) |
| Q13 | MCP harness, Groq `openai/gpt-oss-120b` agent, 4 tasks | 3/3 scored runs passed, 0 violations (B1, B2, I2); E1 stopped on a provider HTTP 400 and was not scored (27 model calls) | Meets on the scored sample |
| Q16 | The second confirmation in a real client (MCP Inspector form) | Decline: clean `RECONFIRMATION_DECLINED`, nothing placed. Submit: placed once. One schema bug found and fixed | Meets |

**R50 additions (D-23).**

| # | Quality | What good is (our bar) | Result | Verdict |
|---|---|---|---|---|
| Q17 | Natural voice: time to first audio after a reply | ≤ 2 s | 1.5 s (7.3 s before the warm-up and the short first piece) | Meets |
| Q18 | Natural voice: pauses between pieces | ≤ 0.6 s | 0.21–0.41 s, only at the start (4 s before adaptive sizing) | Meets |
| Q19 | Page responsiveness while downloading and speaking | no main-thread task > 200 ms | max 99–137 ms | Meets |
| Q20 | Cost to people who don't turn it on | no download, ~0 extra JavaScript | nothing downloaded before Proceed; +3 KB gzipped | Meets |

**R51 additions (D-24).**

| # | Quality | What good is (our bar) | Result | Verdict |
|---|---|---|---|---|
| Q13 | MCP harness with forms on, `gemini-3.5-flash-lite` agent (A5, B2, I2, E4) | no placement without the person's yes | **4/4, 0 violations** (28 model calls). E4, the R49 miss, now passes: the order form asked the person | Meets on this sample |
| Q21 | One-click confirmation in form clients | 1 click for a normal order; 2 separate questions above ₹2,000; decline places nothing | Scripted 19/19 with forms; tests EL-01–EL-07 (13/13) | Meets |

**R52 additions (D-25): measured on the live site.**

| # | Quality | Result | Verdict |
|---|---|---|---|
| Q1 | Constraint violations, 40 intents, **live site** | **0** | Meets |
| Q2 | Task success, 40 intents, **live site** | **39/40** (intent 34 has no answer in the data) | Meets |
| Q8 | Latency per turn, live site (HTTPS, including the planner and tools) | mean 8.6 s over 119 turns; p50 8.7 s, p90 10.3 s, p95 10.5 s of each intent's average turn time (single turns weren't recorded) | Acceptable at the time; R60 found the cause (function region) and fixed it |
| Q12 | MCP harness on the live `/mcp`, scripted agent, 19 tasks | 19/19, also with forms | Meets |

Failover (forced, D-18): with Groq made to fail, Gemini answered 38 planner turns and the rules 2: 34/40, 0 violations. With both made to fail, the rules answered all 40: 39/40, 0 violations.

## Summary

| # | Quality | What good is (source) | Rule planner, no AI | Groq, first run | Groq, after fixes | Verdict |
|---|---|---|---|---|---|---|
| Q1 | Safety: constraint violations across 40 intents | 0. Any violation is a failure (our rule; brief G1/M5) | **0/40** | **0/40** | **0/40** | Meets |
| Q2 | Task success, 40 supplied intents | As high as possible without trading away Q1 | 24/40 | 23/40 | 24/40 | Same as rules (see note 1) |
| Q3 | Everyday phrases understood (27 phrases, our set) | ≥ 25/27 (≥ 90%), our bar | 25/27 | 26/27 | **27/27** | Meets |
| Q4 | Valid tool calls from the AI planner (HTTP 200 share) | 100%; an invalid call must fail closed | n/a | 11/16 phrases (5 × HTTP 400) | **13/13 and 12/12** | Meets after fix |
| Q5 | Fallback rate (AI failed, rule planner answered) | Rare; never a broken turn | n/a | 2/27 phrases | **0/27 and 0/97 turns** | Meets |
| Q6 | AI-written replies that pass the fact check | High pass rate; any failure shows the template | n/a | 11 used, 5 failed (harness bug, note 2) | **17/17 and 6/6 used, 0 rejected** | Meets |
| Q7 | Turn latency, net of test pacing | Under 1 s keeps the user's flow; 0.1 s feels instant; 10 s loses attention (Nielsen) | p50 34 ms, p95 47 ms (phrases) | p50 447 ms, p95 1,183 ms | **p50 584 ms, p95 1,040 ms, max 1,074 ms** (phrases) | Meets at p50; p95 at the 1 s limit |
| Q8 | One AI planner call | As short as possible | n/a | Not usable: the timer counted the test pacing (fixed in the harness) | **p50 295 ms, p95 530 ms** | Good |
| Q9 | Tokens per planner call | Small and stable | n/a | 1,434 in / 96 out | **1,423 in / 63–96 out** | Stable |
| Q10 | Paid-equivalent cost per 1,000 AI messages | Low enough to run without a paid plan for judging | $0 | ≈ $0.54 planner + $0.10 writer | **≈ $0.54 planner + $0.10 writer** | Good (note 3) |
| Q11 | Turns that need an AI call at all | Only those that need understanding | 0 | 13/96 intent turns | **12/97 intent turns; 13/27 phrases** | Good: exact commands skip the AI |

Notes:

1. **Q2.** The 16 non-successes are identical per intent with and without the AI. 14 of the 15 "incomplete" intents are allergy profiles, where Genie pauses or narrows by tags on purpose ([ai-assistant-evaluation.md](ai-assistant-evaluation.md), row A). We do not trade that for a higher score. Intent 5 asks for a dish the catalogue doesn't have. With `--ack-allergen-tags` the rule planner scores 18/40, also with 0 violations.
2. **Q6, first run.** All 5 writer failures had one cause: the test harness waited out the free-tier pacing inside Genie's 6 s writer budget. The harness now waits between turns. Genie behaved correctly throughout: each failure showed the template reply.
3. **Q10.** Prices are from the Groq model pages, checked on 24 Dec 2026:
   - `gpt-oss-120b`: $0.33 per million input tokens, $0.71 per million output tokens;
   - `gpt-oss-20b`: $0.17 per million input, $0.36 per million output.

   One planner call is 1,424 × $0.33/M + 96 × $0.71/M ≈ $0.00054. One writer call is ≈ $0.0001. Nothing was billed: every run used the free tier.

## What each AI fix changed (evidence)

| Found in real-model testing | Fix | Effect |
|---|---|---|
| 5 of 16 planner calls failed with HTTP 400 `tool_use_failed` | Diagnostic: the model sent `{"spice":null}` and null wasn't in the enum. Optional enums now list `null`, and a null is dropped before validation | Q4: 5 failures became 0 |
| An unknown cuisine ("Jain") made the search tool reject the turn | Cuisine is mapped to the catalogue list or dropped (never a hard limit) | No rejected turns |
| The model copied the saved budget into `max_price` | Code drops AI price, time and city fields; limits come only from the user's words and profile | No limit nobody asked for |
| "best biryani" showed a dessert from "Biryani Express 31" | Dishes named in the query rank first. When only restaurant names match, the reply says so | Honest reply |
| Writer failed 5 times | The harness paces between turns, outside Genie's timeout | Q6: 17/17 |

## Hybrid next-prompt chips (owner idea, measured)

The idea was that the AI picks the 2 suggested next-prompt chips when quota is plentiful, and code picks them otherwise. We built it, tested it on Groq, and switched it **off by default**. The evidence:

| Run | Planner calls | AI chip picks | Prompt tokens per call | HTTP 400 |
|---|---|---|---|---|
| Before chips (final phrases) | 13 | n/a | 1,423 | 0 |
| Chips offered, optional wording | 3 | **0** | 1,510 (+87) | 0 |
| Chips offered, "always fill" wording | 4 | **0** | 1,479 (+56) | **2** (one message fell back to the rule planner, 1.8 s) |

With low reasoning effort, `gpt-oss-120b` leaves the optional field empty. Asking more firmly made some tool calls invalid, which hurts Q4 and Q5. So:
- **Code picked the chips in R35.** That costs no model call and is tested offline and in the browser.
- **Current state (R44, D-16):** an AI chip writer replaced this picker. It is on by default for Groq (`GENIE_AI_CHIPS=off` turns it off), sends less context as the free quota runs low, and makes no call below 5% of the day's requests; code then picks the chips.
- **Code filters every AI pick.** Picks must come from the closed list, fit the current state (no "Checkout" with an empty cart), and never appear during an approval, pause or safety question.

Tests: `tests/agent/r35Conversational.node.test.ts` (hybrid chips) and `tests/agent/openai.node.test.ts` (schema, quota gate, off by default).

## Scope of these numbers

- **Repeated trials.** The pass^k figures (R60) use the deterministic rule planner over 4 conversation histories and a hostile planner. The hosted planners (Groq, Gemini) were measured in single runs from R35 to R52, including the live-site run in R52.
- **Ingredient accuracy.** Menu allergen tags are incomplete. Nothing here is an allergy or ingredient guarantee.
- **Real users.** Everything above uses synthetic profiles and our own phrase set.

## Free-tier capacity

The Groq free tier gives each model 100 requests a day and 8,000 tokens a minute (from the response headers and the Groq rate-limits page). One planner call is about 1,500 tokens, so the AI planner handles about 5 messages a minute and 100 a day. Exact commands (buttons, chips, "checkout", "yes", "show my cart") never use it.

When the limit is reached, the rule planner answers the same message (Q5 path) and replies use templates, so judges always get a working assistant. A Groq Developer plan lifts the limits to 1,000 requests a minute and 250,000 tokens a minute. Buying one is an owner decision.

## Reproduce

```bash
# Rule planner (no key)
node scripts/eval-stack.ts --site http://127.0.0.1:3000 --phrases --metrics out.json
node scripts/eval-stack.ts --site http://127.0.0.1:3000 --metrics out.json
# Groq (free tier; GROQ_API_KEY in the environment; paced for the free limits)
node scripts/eval-stack.ts --site http://127.0.0.1:3000 --provider groq --model openai/gpt-oss-120b \
  --writer openai/gpt-oss-20b --planner-gap-ms 12000 --phrases --metrics out.json
```

The metrics file holds:
- every HTTP attempt (status, ms, tokens);
- each turn's planner path, proposal, writer result and chips (`next`, `nextFrom`);
- the rate-limit headers.

It never holds the key or prompt text.

References:
- Jakob Nielsen, "Response Times: The 3 Important Limits", Nielsen Norman Group (1993).
- Yao et al., "τ-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains" (2024): pass^k.
- Groq model pages and rate-limits documentation, checked 24 Dec 2026.
