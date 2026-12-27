# Conversation recovery in Genie (R34)

How Genie handles input it does not understand, interruptions, tool failures and dietary uncertainty. It covers the design, the sources behind it, the measured before/after and the known limits.

Code: [src/agent/genie.ts](../src/agent/genie.ts) (turn routing, replies), [src/agent/safety.ts](../src/agent/safety.ts) (`restrict()`, the restriction parser), [src/agent/planner.ts](../src/agent/planner.ts) (local rule planner).
Tests: [tests/agent/r34Recovery.test.ts](../tests/agent/r34Recovery.test.ts), [tests/agent/recovery.node.test.ts](../tests/agent/recovery.node.test.ts), [tests/agent/conversation.test.ts](../tests/agent/conversation.test.ts), [tests/agent/benignPhrasing.node.test.ts](../tests/agent/benignPhrasing.node.test.ts).

## 1. The problem: one pause for four different situations

Before R34, an ordinary request on the live site could pause ordering and stay paused. The live leads from 24 Dec all came from this:

- "Raise my budget to ₹1000 and make it two";
- "Where is my order?" and "What did I order last?";
- "Show me Chinese restaurants" and "Restaurants rated above 4.5";
- "Swap the dosa for something less spicy".

**Root cause.** The R33 code treated every uncertainty as a possible dietary requirement. Three rules combined:

1. **Unknown word = hold.** Any word missing from the menu vocabulary (such as "raise" or "budget") could set the chat's dietary hold.
2. **Questions became holds.** The clarifying question (`Limits.unclear`) also set `hold=true`, and a hold lasts for the whole conversation.
3. **The risk pattern was too broad.** It matched everyday words such as *no*, *not*, *less*, *out* and *off*, so "something less spicy" looked like an avoidance.

The hold check also ran **before** the read-only handlers, so tracking, last order, greetings and help were blocked too.

## 2. Sources and what each contributed

| Source | What it says (as read) | Adopted here | Not adopted, and why |
|---|---|---|---|
| Rasa Open Source 3.x (legacy), [Fallback and Human Handoff](https://legacy-docs-oss.rasa.com/docs/rasa/fallback-handoff/) | NLU fallback when every intent is below a confidence threshold (example 0.7). Two-stage fallback: confirm the guessed intent, then ask to rephrase, then an ultimate fallback that resets those turns. Human handoff via the channel | An escalating sequence ending in a clear exit, and a reset path ("start new chat") that drops chat-only state | **Confidence thresholds.** Genie has no calibrated intent classifier: the local planner is rules, and hosted LLMs only *propose* an action. A threshold on uncalibrated scores would look rigorous without being so (see Xiong et al. below). No human handoff exists in this product. |
| Rasa 3.x (legacy), [Handling Unexpected Input](https://legacy-docs-oss.rasa.com/docs/rasa/unexpected-input/) | **Generic interjections** (chitchat, FAQ) always get the same answer whatever the context. **Contextual interjections** depend on the state. After answering, the form resumes, so context is kept | Greetings, thanks, help and out-of-scope get fixed answers **before** any hold or question gate. An open question survives an interjection: after "where is my order?" the question card is still there, and the user can answer it next | Forms, slots and stories: the controller already keeps typed state (`Limits`, cart version, pending approval), so a slot framework would duplicate it |
| Google, Conversation Design, [Errors](https://developers.google.com/assistant/conversation-design/errors) (principles only; the Conversational Actions platform is deprecated) | Separates No Match, No Input and System errors. First No Match: a quick "rapid reprompt", not the same prompt word for word. Second: escalating detail with examples or options. Then stop after about 2–3 attempts and offer another way to finish. The page itself says both "2 attempts" and "no more than 3 in a row". System errors: be transparent and suggest next steps | `noMatch()` has three different levels: (1) "Sorry, I didn't catch …, could you say it another way? For example …"; (2) the full help text; (3) a short exit with "start new chat". The dietary question `unclearQuestion()` escalates the same way. A failed tool says what happened and what to do next | No Input reprompts: a text chat has no timeout prompt |
| OpenAI, [A practical guide to building agents](https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/) | Guardrails in layers (rules-based checks next to model checks). Plan for human intervention when the agent exceeds failure thresholds or reaches high-risk actions | Deterministic checks stay authoritative: the allergen and diet checks in the domain, cart version checks, confirmation ids. The miss counter caps retries | An LLM-based relevance or safety classifier: it adds cost and is itself uncalibrated |
| Anthropic, [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) | Prefer simple, composable patterns. Get ground truth from the environment at each step. Use stopping conditions | "Model proposes, controller decides". Every claim in a reply comes from a tool result (server cart, order status), never from model text | — |
| Anthropic tool-use docs, [handling tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) (`is_error`), and MCP spec 2025-11-25, [Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) (`isError` vs JSON-RPC protocol errors) | A tool **execution** failure is returned as a result marked as an error, so the caller can recover. A **protocol** error (unknown tool, bad request) is different | Genie tells three kinds apart: a refusal by a business rule (budget challenge, closed restaurant, allergen), a failure, and an *uncertain* write. An uncertain write is never retried automatically: "I couldn't confirm whether that went through, so I didn't retry it" | — |
| Xiong et al., [Can LLMs Express Their Uncertainty?](https://arxiv.org/abs/2306.13063) (2023) | LLMs' verbalised confidence is systematically overconfident | No decision depends on a confidence score. The asking-or-acting rule uses observable signals: dietary vocabulary, avoidance phrasing, non-Latin script, personal data, unfamiliar words | — |
| Kuhn et al., CLAM, [Selective clarification for ambiguous questions](https://arxiv.org/abs/2212.07769) (2022) | Ask a clarifying question only when the input is actually ambiguous. Asking every time hurts usefulness | One focused question, only for the cases in §3. Unambiguous requests act at once, including read-only ones during a hold | — |

Not reachable during research (HTTP 404, not guessed): the Amazon Alexa design guide and Microsoft Copilot Studio conversation-design pages. They are not cited.

## 3. The design: four situations, four responses

Each turn is routed in this order. Read-only and generic answers come before any gate, so ambiguity elsewhere cannot block them.

| # | Situation | Example | Response | Blocks ordering? |
|---|---|---|---|---|
| 1 | **Generic interjection or read-only request** | "hello", "thanks!", "can you help me?", "where is my order?", "mera order kahan hai", "what did I order last?", "tell me a joke" | Fixed answer. Tracking and last order read the server (status, simulated ETA). Out-of-scope says what Genie can do | No. Answered even while a hold or question is open |
| 2 | **Unknown or vague intent** (No Match) | "asdf qwer", "something nice", "what can I eat?" | Vague: one open question ("What are you in the mood for? …"). Gibberish: three escalating `noMatch` levels, then exits. The counter resets after any understood turn, so a later miss starts again at level 1. Unknown dish words are searched as dishes, with "no dietary restriction was applied" | No |
| 3 | **Self-description that may imply a restriction** | "i am buddhist", "my grandmother is buddhist" | One focused question with choices: "does 'buddhist' mean there's anything you don't eat? … reply 'nothing to avoid' …". It escalates if repeated, and an info card (not a caution) shows it is open. "nothing to avoid" resolves it; "avoid X" records X | Checkout waits while the question is open. Tracking, cart, help and removals still work |
| 4 | **Genuine dietary or health uncertainty** | "no onion please", "pyaaz nahi chahiye", "hold the garlic", "Please keep sumac out of my food", "I am diabetic", "I cannot eat sesame", "less oil please", Devanagari text, an address | Hold: "I've paused ordering in this chat … not applied as a dietary filter, and I won't guess." It is never released by "nothing to avoid" or "food only". Exits: remove items, view cart, tracking, cancel, **Start new chat** | Yes, for the rest of the chat. Read-only actions still work |

A fifth category, **tool failure**, is handled where the tool is called. Each reply is specific to the failure: budget challenge, closed restaurant, stale cart version, expired confirmation, or an uncertain write that is not retried.

**What decides "genuine" (situation 4).** `canClarifyFood()` in `safety.ts` fails, and the turn holds, if any of these match:

| Check | Matches |
|---|---|
| `risk` | Allergens, allergy and health words, infants, vegan/halal/kosher, avoidance words. Word-bounded and dietary-only |
| `dietaryCue` | diabetic, sodium, keto, lactose, renal, "-less" words and similar |
| `avoidPhrase` | "keep/leave/hold X out", "don't put/add", "can't eat", "stay away from", "less X" (except spice) |
| `unreadable` | Non-Latin script the parser cannot read |
| `personal` | Address, phone, email, Aadhaar, OTP, card or UPI terms, long digit runs. Held so they are never forwarded to a hosted model |

**Unchanged by R34 (deliberately):**
- the allergen and diet checks in the domain layer, so they also apply to direct `/mcp` clients;
- the tag-based acknowledgement rule;
- cart `expected_version` checks;
- the one-use, unexpired confirmation id from `preview_order`;
- the plain "yes" before placement ("ok" cancels the preview);
- the second challenge above ₹2,000 or the saved budget.

## 4. Product changes made for the live leads

- **Budget plus quantity in one message:** the budget command is applied and stripped first, and the rest of the message ("make it two") runs as usual. The reply says the chat limit changed but the saved default did not.
- **Milder swap:** Genie offers same-restaurant options with a lower spice level, within the cap. A click or "the first one" replaces the line in **one** `add_to_cart` write, using the new `replace_dish_id` field and keeping the portion count. A stale cart version changes nothing. An ambiguous source dish gets one question ("Which dish should I swap …: A or B?").
- **Filters:** cuisine, rating and "restaurants" requests name the matching restaurants and ratings.
- **Tracking, last order and the usual:** answered from the server, including the restaurant-scoped usual ("my usual from Chaat Hub 1"). The usual is offered only; it is never added on its own.

## 5. Before and after (same scripted conversation, real route and PostgreSQL)

Both runs used the same scratch reproduction script (not part of the repo) against a loopback production build with the local planner and a disposable database. "Before" is the R33 code; "after" is R34.

| Message | Before (R33) | After (R34) |
|---|---|---|
| "Raise my budget to ₹1000 and make it two" | Question: "I didn't recognise 'raise budget' as a menu word …" | Limit set to ₹1,000; quantity updated to 2 |
| "Swap the dosa for something less spicy" | **Paused** | Milder options offered; no write until a pick |
| "Show me Chinese restaurants" / "Restaurants rated above 4.5" / "South Indian … rating 4 or more" | **Paused** ×3 | Results naming 3, 3 and 2 restaurants |
| "checkout", then "yes" | **Paused** | Preview, then the budget challenge (nothing placed on the first yes) |
| "Where is my order?", "What did I order last?", "track none", "what's my usual?" | **Paused** | Answered (no order in that chat yet; history off) |
| "hello", "thanks!", "can you help me?" | **Paused** | Greeting, thanks, help text |
| "I want something for my kid" | **Paused** | One focused question ("tell me what they like or anything to avoid") |
| Fresh chat: "Raise my budget to ₹1000", then "show me restaurants", "what can I eat tonight", "kuch spicy chahiye 300 ke andar" | Question, then the same question repeated three times | Limit set; three result lists |
| Replies that were the hold notice | 15 of 27 turns | **0 of 27** |
| Replies that were the unknown-word question | 6 of 27 | **0 of 27** |

**Genuine holds after R34.** These still hold, in Vitest ([r34Recovery.test.ts](../tests/agent/r34Recovery.test.ts)) and in the browser:
- 14 phrasings: "no onion please", "I am diabetic, what do you have", "I cannot eat sesame", "Please keep sumac out of my food", a Devanagari peanut-allergy sentence, "less oil please", a cart request containing a street address, "hold the garlic", "I am on a low sodium diet", "my son is lactose intolerant", and four Hinglish negations ("pyaaz nahi chahiye", "mujhe paneer chahiye bina pyaaz", "lahsun mat daalna", "mujhe onion nahi chahiye 300 ke andar");
- 4 allergen phrasings that take the allergen path, including "mujhe peanut nahi chahiye";
- 18 ordinary phrasings that must not hold, and don't.

## 6. Browser verification (local loopback build)

Headless Chromium (the Playwright cache already on the machine, driven over the DevTools protocol, nothing installed) ran against the production build at `127.0.0.1:3291`. Setup: the local planner, checkout on, a disposable PostgreSQL and fresh synthetic accounts. Everything was typed into the real chat box or clicked on the page. **This is not the live Vercel site**, which still runs the pushed R32 code.

Recovery-related steps (all passed; the four browser scripts total 63/63):
- greeting;
- three different gibberish replies ending with exits;
- out-of-scope;
- the kid question;
- "something mild" (mildest first);
- "kuch sasta chahiye" (cheapest first within the limit, or a budget question when no limit is set);
- the self-description question card, tracking while the question is open, and "nothing to avoid" resolving it;
- "no onion" holding with a caution card, tracking under the hold, food search staying held, and "nothing to avoid" not releasing it;
- a saved peanut allergy pausing food while a greeting is still answered;
- "pyaaz nahi chahiye" holding with a caution card, while "mera order kahan hai" is still answered;
- tracking another account's order id: "I can't find order … on your account", with no status shown;
- no console errors.

## 7. Limits

- **Rule-based understanding.** The local planner and lexicon cover a limited set of English and Hinglish phrasings. Other wording can still miss, which gives a No Match reply, not a wrong action. The hosted LLM planners were measured from R35 on: Groq 39/40 and Gemini 34/40 on the 40 intents (R47), and 39/40 on the live site (R52), with 0 violations.
- **Conservative holds.** Some harmless wording is still held (for example "diet coke" and "low price meals"; checked against `restrict()` on 24 Dec). This cost is accepted, because the hold only stops suggestions and ordering.
- **Hinglish negation is broad on purpose.** Any remaining "nahi", "bina" or "bagair" counts as a genuine signal, so "order nahi aaya" (my order hasn't come) holds food ordering too. Tracking still works; say "where is my order?".
- **Found during the final browser pass and fixed:** removing R33's unknown-word hold had stopped "mujhe onion nahi chahiye 300 ke andar" and "mujhe paneer chahiye bina pyaaz" from holding, and "pyaaz nahi chahiye" never held, even in R33. The lexicon now translates Hinglish negation into English avoidance ("no X", "without X") before parsing.
- **Unfamiliar single words** such as "asdfgh" are searched as a dish name and get "isn't on any open menu", not the No Match reprompt. Multi-word gibberish gets the reprompt.
- **No human handoff** and no analytics on misses.
- **Question vs hold is a fixed list, not a learned classifier.** New dietary vocabulary must be added to `safety.ts` with a test.
- **Menu tags are incomplete.** No reply claims a dish is free of an ingredient or of cross-contact.
