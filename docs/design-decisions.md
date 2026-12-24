# Design decisions: what we built, why, and what it costs

A learning log of the product and design decisions behind Twiggy Genie. Each entry gives:
- the request or problem that started it;
- the choice we made;
- why;
- the advantages and disadvantages;
- the trade-off we accepted;
- the alternatives we turned down;
- where the code lives.

**Read this alongside:**
- [PROJECT_DECISIONS.md](../PROJECT_DECISIONS.md) (PD-01 to PD-31): the first-slice decisions from 23–24 Dec.
- [DECISIONS_AND_STAR.md](../DECISIONS_AND_STAR.md): the early architecture choices and challenge stories.
- [conversational-architecture.md](conversational-architecture.md): how the chat works.
- [quality-scorecard.md](quality-scorecard.md): what was measured.

This file starts at the owner-driven changes (R32 onward). The rule for new work: **every new feature or reversal adds an entry here before it is pushed.**

Status words: *built* (code and tests exist), *verified locally* (passed on a loopback build with a disposable database), *live* (pushed and deployed), *not built*.

---

## D-01 · Who decides: the model or the code?

**Decision.** The AI only *proposes* an action from a closed list. Code (the Genie controller and the MCP server) checks every argument and every safety rule before anything happens. This principle comes first; every later entry follows it.

**Why.** A language model can misread, hallucinate, or be steered by text inside the data. One example: restaurant R111's description contains a fake "Assistant:" instruction. Ordering food touches money and allergies, so the final say must sit with code that behaves the same way every time.

| Advantages | Disadvantages |
|---|---|
| Safety rules can't be talked around | More code to write: every action needs a validator |
| Every model (Groq, Gemini, xAI, the rule planner) obeys the same rules | The AI can't do anything the list doesn't allow, even something sensible |
| Behaviour is testable without a model | Some replies feel more scripted than a free chatbot's |

**Trade-off accepted.** Less freedom for the AI in exchange for predictable, testable ordering.

**Where.** `src/agent/genie.ts` (controller), `src/agent/contract.ts` (closed action list), `src/domain/` (rules enforced again on the server).

---

## D-02 · Allergies: pause by default, opt-in tag-based ordering (R32)

**Request.** 27 of the 40 organizer intents carry an allergy. Under the original blanket pause ([PD-27](../PROJECT_DECISIONS.md)), none of those users could order.

**Decision.** Any saved allergy still pauses ordering by default. On `/account` the user can tick **Order using menu allergen tags**. Genie then offers and orders only dishes whose tags list none of that user's allergens. Every reply that shows dishes says tags can be incomplete and don't cover cross-contact. The pause stays in three cases: an unrecognised allergy label, an allergy stated only in chat, or the box left unticked.

**Why.** It is the user's informed choice on incomplete data, not a claim the food is safe. The default stays conservative for everyone who doesn't opt in.

| Advantages | Disadvantages |
|---|---|
| Allergy users can order at all | Tags only list seven allergens and may be incomplete |
| Never tells anyone a dish is "safe" | The warning repeats on every list, which some users will find noisy |
| Enforced on the server, so `/mcp` clients get the same rule | The M6 scorer can't count these as passes: tags can't prove an allergen is absent |

**Alternatives turned down.**
- Trust the tags silently: this would claim safety the data can't support.
- Keep the blanket pause: safest, but most intents become unusable.

**Open item.** PD-27 in PROJECT_DECISIONS.md still describes the old rule. The owner or Codex should update it.

**Where.** `src/domain/` restriction checks; the account checkbox in `app/(genie)/account/`.

---

## D-03 · Three-layer conversation: AI understands first (R35)

**Request.** Make the chat understand ordinary language first, instead of matching rigid patterns.

**Decision.** There are three layers:
1. **AI planner.** It reads each ordinary message and proposes one of 13 closed actions.
2. **Controller.** It checks and runs the action.
3. **Writer (optional, `GENIE_WRITER_MODEL`).** A second model phrases the reply from verified facts, and code checks every sentence.

Exact commands (button taps, "checkout", "yes") skip the AI entirely. If the AI fails or hits a rate limit, the deterministic rule planner answers.

**Why.** It gives natural language without giving up control (D-01). The fast paths make buttons instant and free. The fallback keeps the site working when the free tier runs out.

| Advantages | Disadvantages |
|---|---|
| Understands messy phrasing and Hinglish better | Every ordinary message costs a model call (the free tier is shared with the live site) |
| Buttons and "yes" never depend on the model | More moving parts: the planner, writer, fallback and fact checker all need tests |
| Survives outages through the rule planner | Replies can differ slightly between runs; one Groq run is not proof (pass^k is still unmeasured) |

**Measured (Groq free tier, one run).**
- Everyday phrases: 27/27, against 25/27 for the rule planner.
- 40 intents: 24/40 with 0 violations, the same per intent as the rule planner.
- Turn latency p50: 584 ms.

**Where.** `src/agent/genie.ts`, `src/agent/openai.server.ts`, `src/agent/gemini.server.ts`. See [conversational-architecture.md](conversational-architecture.md).

---

## D-04 · Suggested next prompts (chips): code predicts them (R35)

**Request.** Show tap-to-send suggestions under replies, so users don't have to type.

**Decision.** Chips come from a closed list (`NEXT_PROMPTS`), and **code** picks them from the state the turn leaves behind. Letting the AI pick them was built, but it is off by default (`GENIE_AI_CHIPS=on`) and only runs while the rate-limit headers show plenty of quota.

**Why.** In testing on Groq `gpt-oss-120b`, the AI picked **0 chips in 7 calls** and caused 2 invalid tool calls. Code picks were free, instant and always valid.

| Advantages | Disadvantages |
|---|---|
| No model cost, no latency, never an invalid chip | Chips are predictable rather than creative |
| Each chip is a command the controller already handles | New chip ideas need code changes |

**Lesson.** Measure an AI feature before turning it on. Here, "smarter" meant worse.

**Where.** `nextOptions` / `suggestNext` in `src/agent/genie.ts`; chip row in `app/(genie)/genie/page.tsx`.

---

## D-05 · UI design system: interaction states, not a redesign (R36)

**Request.** "This looks ugly rectangle when I click it… refer a professional design base."

**Problem.** The browser drew a square orange outline *inside* the rounded message box. Several colours also failed contrast minimums, for example the orange Add-button text at 3.91:1 against the required 4.5:1.

**Decision.**
- Shared design tokens (colours, radius, control heights, focus ring) go in `app/global.css`.
- Focus follows Shopify Polaris and WCAG 2.2:
  - a text field shows **one rounded green ring on its container** (`:focus-within`);
  - keyboard focus shows a 2 px ring that follows each control's shape (`:focus-visible`);
  - a mouse click on a button shows no ring.
- Hover, pressed and disabled states are added.
- Controls are at least 36–40 px tall.
- Contrast fixes:

  | Element | New value | Contrast |
  |---|---|---|
  | Accent | `#c2410c` | 4.71:1 |
  | Focus ring | — | 9.36:1 |
  | Field border | — | about 3.4:1, above the 3:1 needed for non-text |
  | Placeholder | — | 4.72:1 |

**Why Polaris + WCAG.** Polaris documents a clear, tested focus pattern (a ring separate from the border, with an offset). WCAG gives measurable pass/fail numbers instead of taste.

| Advantages | Disadvantages |
|---|---|
| One place to change colours and states | Hand-written CSS: accessibility is ours to test (no component library does it for us) |
| Measurable contrast, keyboard-friendly focus | Only interaction states and contrast were fixed; layout and typography were not redesigned |
| No new packages (package.json is frozen) | Not tested with a screen reader yet |

**Alternatives turned down.**
- Install a component library (Polaris React, shadcn/Tailwind): needs install approval and touches package.json. It would also mean restyling every component two days before the deadline.
- Remove the outline entirely: this fails keyboard users and WCAG.

**Scope note.** This was **not** a full UI overhaul. See "Open decisions" below.

**Status.** Verified locally (focus check 10/10). Not live until pushed.

---

## D-06 · Yes / No chips during order approval (R37)

**Request.** "Why there is no suggestion for yes or no, why I need to write yes or no."

**Decision.** While an order review waits for consent, the chips are exactly **Yes** and **No**. They send the same words as the card's **Place order** and **Cancel** buttons. The page used to hide chips while a review card was open; it now shows them.

**This reverses an R35 rule:** "consent is never one suggested tap away." The reasons it is acceptable:
- **It was already one tap.** The card's Place order button already existed, so Yes adds no new power.
- **The consent rules are unchanged.**
  - A fresh preview is needed.
  - Its confirmation id is one-use and expires after 10 minutes.
  - Any cart change cancels the approval.
  - A total above ₹2,000 or the saved budget asks twice.
- **Only code shows these chips.** Yes and No are removed from the list the AI may pick from, so a model can never put Yes in front of you.

| Advantages | Disadvantages |
|---|---|
| Matches the reply text ("Reply yes…"), so nobody has to type | Two controls do the same thing (card buttons and chips) |
| Works for every yes/no question, not only checkout | A reflexive tap is easier; mitigated by the visible review and the second confirmation |

**Alternatives turned down.**
- Rewording the reply to "tap Place order": typing users still need the word, and you asked for the chip.
- Removing the card buttons: they show the total ("Place order · ₹124"), which is clearer.

**Where.** `nextOptions` in `src/agent/genie.ts`; `CONSENT_PROMPTS` in `src/agent/contract.ts`; `app/(genie)/genie/page.tsx`.

**Status.** Verified locally.

---

## D-07 · Closing-time note at checkout (R37)

**Request.** At checkout, show the dish's restaurant with a small line giving its closing time. Show only the closing time, not the opening time, and only when one hour or less is left.

**Decision.**
- `preview_order` computes `closes_soon` on the **server** from the restaurant's `open_hours` in India time.
- The review card shows one plain line: "◷ Tiffin Darbar 63 closes at 23:00 · 40 minutes left". At ten minutes or less it reads "only 8 minutes left".
- Genie's reply starts with the same sentence.
- **The number counts down** every minute while the card is open. It counts from when the card appeared, not from the device clock, so a wrong phone clock can't skew it.
- **Wording is deliberately calm.** The owner asked for "a simple minimalist note", with no "hurry" or alarm words and no colour change near closing. Only the word "only" marks the last ten minutes.
- Nothing is shown when more than 60 minutes are left, when the hours are malformed, or when the time is outside the listed hours.
- It is **information only**. It never blocks an order.

**Why these choices.**
- **Server, not browser:**
  - a browser's clock or time zone can be wrong;
  - MCP clients get the same field;
  - it is computed from the same data the order uses.
- **Never blocks:** the brief says `is_open` decides whether a restaurant takes orders. Blocking on listed hours would contradict the supplied data.
- **India time, fixed +05:30:** India has no daylight saving, and all restaurants are in Indian cities.
- **Overnight hours** (for example 18:00–02:00) are handled.

| Advantages | Disadvantages |
|---|---|
| Users know to order before closing | Genie's reply text is fixed when the review is made (only the card counts down) |
| No noise the rest of the day (your 1-hour rule) | Minutes are rounded up, so "40 minutes" can overstate by under a minute |
| Calm wording doesn't pressure the user | No colour cue in the last ten minutes, by choice; "only" is the only signal |
| Same answer for web and MCP | Uses listed hours only: no holidays, prep time or kitchen cut-off |
| | If listed hours say closed but `is_open` says open, no note shows and the order is allowed (we follow the brief's flag) |

**Not built yet.**
- **The note in the cart panel** (only the checkout review has it). That's a possible next step.
- **A warning when delivery time runs past closing.** In the test, the ETA was 43 min with 40 min left. It doesn't matter if the kitchen only needs to accept the order before closing, but the owner may want a rule.

**Where.** `src/domain/hours.ts` (`closingSoon`), `src/domain/checkout.ts` (`previewOrder`), `src/mcp/checkoutSchemas.ts`, `src/agent/genie.ts`, `app/(genie)/genie/page.tsx`.

**How it changed.**
1. The first version showed a fixed number. The owner's question, "the minutes don't count down?", led to the live countdown.
2. A trial "Hurry:" reply and a red style for the last ten minutes were removed at the owner's request.

**Status.** Verified locally on the real catalogue: the hours were edited only in a disposable database. A browser check waits on the card and sees it count from 11 to "only 10 minutes left".

---

## D-08 · "Something sweet" means the Desserts category (R37)

**Request.** "Order something sweet" showed sweets but also Hakka noodles and Chole Bhature.

**Cause.** The word "sweet" was matched against **restaurant names**. In Delhi, "Sweet House 27" is Chinese and "Sweet Kitchen 81" is North Indian.

**Decision.** When the whole request is a category phrase, Genie searches the Desserts cuisine and drops the word search. Matching phrases include "something sweet", "sweets", "sweet dish", "dessert", "mithai" and "meetha".

**Why only the whole phrase.** "Sweet corn soup" or "Sweet Co 111 menu" must still work as dish or restaurant searches.

**Data check.**
- The catalogue has 13 Desserts restaurants.
- Their menus contain only sweets: brownie, fruit custard, gulab jamun, peanut chikki and rasmalai, in several sizes.
- A keyword check found no sweet-named dishes in other restaurants.

So the category is a reliable signal **in this dataset**.

| Advantages | Disadvantages |
|---|---|
| Only sweet dishes appear | A fixed word list: other phrasings may be missed |
| Deterministic and free (works with the rule planner too) | If a future catalogue adds sweets to non-dessert restaurants, they won't appear |
| Restaurant-name search still works for real names | Only "sweet" is mapped; "something healthy" and similar are not |

**Alternatives turned down.**
- Stop matching restaurant names: users really do search by name, for example "Chaat Hub 1".
- Leave it to the AI: the rule planner and fast paths wouldn't benefit, and every attempt costs quota.

**Allergy rules still apply.** Peanut Chikki only appears for users whose rules allow it.

**Where.** `sweetCategory` in `src/agent/genie.ts`.

---

## D-09 · "Show more" for alternatives, no add-on suggestions yet (R37)

**Request.** After a list, offer a suggestion to see different alternatives or add-ons.

**Decision.**
- A **Show more** chip appears only when the search found more eligible dishes than it showed.
- Tapping it reruns the **same** search with the same filters, and hides dishes already shown.
- At the end it says "That's everything I found" and keeps the earlier options.

**Add-ons ("would you like a dessert with that?") are not built.**
- The catalogue has no pairing data, so any pairing would be a guess.
- Upsell prompts can feel pushy.
- Each extra item is another cart decision before checkout.

| Advantages | Disadvantages |
|---|---|
| Alternatives in one tap, same constraints kept | Remembers only the last search |
| Never repeats a dish | No "different style" option; that needs a new request |

**Where.** `state.more` and `moreWords` in `src/agent/genie.ts`.

---

## D-10 · Light and dark themes (R38)

**Request.** "Let's add adaptable UI like dark mode or light mode."

**Decision.**
- **Three choices: System (the default), Light and Dark.** A small segmented control sits in every page header (Genie, account, home).
- **The choice is saved on this device only**, in the browser's local storage. Nothing goes to the server or the account.
- **A tiny script in `<head>`** puts `data-theme="light"` or `"dark"` on the page before it is first drawn. `app/global.css` then swaps every colour token.
- **With System, the page follows the device live.** Switching your phone to dark mode changes the open page without a reload.

**Why each choice.**
- **System as the default:** most people have already told their device what they want, so we start from that instead of guessing.
- **Three options, not a two-way switch:** a plain light/dark switch can never go back to "follow my device" once it's been tapped.
- **Device storage, not the account:**
  - The server never needs the choice, so pages stay static and fast.
  - It works when signed out.
  - No database change is needed.
- **The pre-paint script:** without it, a dark-mode user would see a white flash on every load. This follows the installed Next.js guide, "Preventing flash before hydration". The browser check confirms the very first frame is already dark.
- **The dark palette is designed, not inverted.**
  - The brand green becomes a light green (`#5cc994`) with near-black text on filled buttons. Dark green on a near-black page would be hard to see.
  - Tinted panels become deep, low-glare versions of the same colours.
  - Shadows get stronger, because soft grey shadows vanish on dark backgrounds.
- **Every colour is a token.** Components never use raw colours, so the two themes can't drift apart. A unit test enforces this. It checks that the dark theme defines every colour token the light one has, and that no stylesheet hard-codes a colour (except three decorative status dots).

**Measured.** An automated browser audit checks the contrast of every visible piece of text in both themes, on the Genie page (with options, cart and review card), the account page and the home page. Everything meets WCAG:

| Theme | Lowest contrast measured |
|---|---|
| Dark | 6.75:1 |
| Light | 4.7:1 |

| Advantages | Disadvantages |
|---|---|
| Comfortable at night; respects the device setting | The choice doesn't follow you to another device or browser |
| No flash, no hydration warnings, works signed out | The inline script would need a nonce if a strict Content-Security-Policy is ever added |
| One token system for both themes | Every new colour must be added twice (light and dark); the test catches a missing one |
| | The theme buttons are 32 px, a little smaller than main controls (still above the 24 px WCAG minimum) |

**Alternatives turned down.**
- **The `next-themes` library:** needs a package install, and package.json is frozen.
- **CSS-only (`prefers-color-scheme`):** no manual override, so you couldn't pick Dark on a light device.
- **A cookie read by the server:** per the Next.js docs, reading it in the root layout makes every page dynamic.
- **The CSS `light-dark()` function:** it would be neater, but older iPhones (Safari before 17.5) would lose every colour.

**Fixed along the way.**
- The password meter's amber "fair" bar was 2.3:1 on white; it is now 3.6:1.
- The home page's table caption had its first letter clipped.
- On phones, the header held logo, links and theme control on one row by visually hiding the "Twiggy Genie" wordmark below 34rem. Screen readers still hear the name.

**Not built.**
- Saving the theme to the account.
- A separate high-contrast theme (Windows high-contrast mode is still respected).
- Colouring the mobile browser's address bar.

**Where.** `app/theme.ts` (choice logic and pre-paint script), `app/ThemeToggle.tsx`, `app/theme.module.css`, the dark tokens in `app/global.css`, `app/layout.tsx`, the three page headers, `tests/ui/theme.node.test.ts`.

**Status.** Verified locally: 21 browser checks (first-frame theme, saved choice across reloads and pages, live device switching, keyboard focus, phone width, contrast in both themes, no console errors), plus the 101 earlier browser checks. Not live until pushed.

---

## D-11 · A dish request is answered by dishes, not restaurant names (R39)

**Request.** "It should not be like they need biryani, but we will serve a rasmalai and say we don't have that… suggest biryani which has biryani restaurant."

**The problem.**
- Search matches the words you type against the dish name, the restaurant name and the cuisine, all together.
- Bengaluru has no biryani dishes. Its only "biryani" is the name of a dessert shop, Biryani Express 31.
- So "veg biryani under 300" in Bengaluru found that shop and listed Rasmalai, with a message that biryani isn't available. The demo login `judge_veg` is in Bengaluru, and the README told judges to try exactly that phrase.

**Decision.**
1. **A word found only in a restaurant's name doesn't count as a dish match.**
   - If "biryani" appears in a restaurant's name but not in a dish's name or the restaurant's cuisine, that dish is not offered for "biryani".
   - Exception: you are clearly naming the restaurant. That means two or more words of its name ("Biryani Express"), or its number ("Biryani 31"). Then its dishes are shown, and the reply says they come from a restaurant whose name matched.
2. **Savoury requests get savoury alternatives.** When the dish isn't on any open menu, Genie says so and offers other dishes that keep every limit. Dessert shops are now left out of those alternatives, unless nothing else fits. Sweet requests still go to Desserts (D-08).
3. **The first suggestion chip depends on your city.** Before, the welcome chips were fixed and started with "Veg biryani under ₹300" everywhere.
   - When the chat opens, the server checks your area. It offers the first of Veg biryani, Pav bhaji, Dosa or Veg fried rice (each under ₹300) that has an open restaurant with an orderable dish of that name for your diet and allergy settings.
   - Hyderabad, Chennai and Mumbai see biryani. Bengaluru, Delhi and Pune see pav bhaji.
   - If none fits, or your allergy settings pause ordering, no food chip is shown. Genie never suggests something it can't order.
4. **The demo logins now show two scenarios.** `judge_veg` moved to Hyderabad, so "veg biryani under 300" works there. `judge_peanut` stays in Bengaluru, where asking for biryani shows the honest "not on any open menu" answer with savoury alternatives.

**Why each choice.**
- **The rule is narrow on purpose.** A first attempt that required every word to appear in a dish name broke eight existing tests. For example, "paneer from Punjabi Dhaba" uses words found only in the restaurant name. Ignoring only words that appear *just* in the name fixes the false match without breaking real restaurant requests.
- **Probing on the server:** the chip is checked against the same search and the same allergy rules as an order, so a chip is a promise Genie can keep. It costs up to four searches once per chat, not per message.
- **Moving a login rather than the data:** the catalogue is the official dataset, so we don't edit it. A judge account is a shared synthetic profile, and its city is an ordinary profile setting anyone can change on `/account`.

| Advantages | Disadvantages |
|---|---|
| No more "we don't have biryani, here's Rasmalai" | Naming a restaurant by one word of its name ("Express") no longer lists its dishes. You need two words, its number, or "from <restaurant>" |
| Chips only promise food that exists for you | Opening a chat now makes up to four extra database searches |
| Judges see a success case and an honest-failure case | A shared login can be edited by anyone, so its city may drift |
| Alternatives stay on topic (savoury for savoury) | Someone who would happily take a dessert gets one only by asking |

**Alternatives turned down.**
- **Searching dish names only:** this breaks "dishes from <restaurant>" and the restaurant-filter replies.
- **Renaming or recategorising Biryani Express 31:** the dataset is fixed by the brief.
- **Hiding the biryani chip everywhere:** this loses the best demo in the three cities that do have biryani.
- **Asking the AI which chip to show:** the code already knows the menu exactly, which is the same reasoning as D-04.

**Where.** `byDish` and the savoury alternatives in `src/agent/genie.ts`, `src/agent/starters.ts`, the `starters` field of the done frame (`src/agent/contract.ts`, `src/agent/availability.ts`, `src/agent/chat.ts`), and the welcome chips in `app/(genie)/genie/page.tsx`. Tests: `tests/agent/starters.node.test.ts`, the R39 test in `tests/agent/r35Conversational.node.test.ts`, and the biryani case in `tests/agent/r34Recovery.test.ts`.

**Status.** Verified locally: 8 browser checks on the real catalogue. Bengaluru gets the pav bhaji chip and an honest biryani answer with no desserts. Hyderabad gets the biryani chip, and tapping it shows only biryani dishes. A paused allergy account gets no food chip. Plus all earlier browser suites, offline, Vitest and PostgreSQL tests. Pushed with R36–R38.

---

## D-12 · What happens after you sign in or save your profile (R40)

**Request.** "It showed profile is saved, but after that what? … I felt stuck as a user." The owner had saved a profile on the live site and was left on the form with no next step.

**What was wrong.**
- The account page had **no link to Genie at all**. The header showed only the "Twiggy Genie" home link, a "Delivery profile" label and the theme control.
- After signing up, logging in or saving, the page stayed put, and the only way to Genie was via the home page.
- Every message, including "Delivery profile saved.", used the warning orange, so a success looked like a problem.

**Decision.**
1. **Signing up or logging in goes straight to Genie.** Ordering is the reason people sign in, so there is no choice to make.
2. **Saving changes stays on the page**, then shows "Delivery profile saved." in green, with an **Open Genie →** button right under it. Log out moves below that.
3. **The account header gets the same "Genie · Delivery profile" links as the other pages**, so Genie is always one click away.

**Why save doesn't auto-redirect.**
- **You can see what was saved.** The summary card updates in place, and you can fix a typo straight away.
- **Errors and success appear in the same spot.** A redirect would hide a failure message, or make a success feel like a page jump.
- **Screen readers announce "Delivery profile saved."** That announcement would be cut off by navigating away.
- **One click is cheap.** Open Genie is a 44 px button directly under the message, and it already has keyboard focus order right after Save.
- **Common practice:** settings pages confirm in place; sign-in flows continue to the product.

| Advantages | Disadvantages |
|---|---|
| Never stuck: Genie is linked from the header and offered after every save | Saving takes one extra click to reach Genie |
| New and returning users land where they order | Someone who logs in only to edit the profile lands on Genie and must click "Delivery profile" |
| Success no longer looks like a warning | Two green buttons (Save, Open Genie) appear together after a save |

**Alternatives turned down.**
- **Auto-redirect after save.** This was the owner's first idea; the reasons above are why the button won. It's a one-line change if preferred.
- **Return to where you came from (`?next=`):** more moving parts and URL handling for little gain here.
- **A toast notification:** it disappears, and is easy to miss on phones.

**Where.** `app/(genie)/account/page.tsx` and `app/(genie)/account/account.module.css`.

**Status.** Verified locally: 11 new browser checks, covering:
- the header links;
- the save message colour and button, and that Open Genie lands on Genie with the new budget;
- signing up through the form opens Genie;
- phone width, and contrast in both themes (lowest 5.14:1 light, 7.6:1 dark).

The account flow check (h1) was updated for the redirects, and all earlier browser suites pass. Pushed by the owner on 25 Dec (`0e5879e`), and the Vercel deploy succeeded.

---

## What we chose not to build (and why)

| Feature | Why not (yet) |
|---|---|
| Voice, group orders, weather (brief bonuses) | Time; the mandatory items came first |
| Add-on suggestions | No pairing data; risk of pushy upsell (D-09) |
| Closing note in the cart panel | Built at checkout first; the cart panel is a follow-up (D-07) |
| AI-picked chips by default | Measured worse than code (D-04) |
| Component library for the UI | Needs an install and package.json changes near the deadline (D-05) |
| Theme saved to the account | Device storage keeps pages static and needs no database change (D-10) |
| Blocking orders near closing | Contradicts the brief's `is_open` rule (D-07) |

## Open decisions (waiting for the owner)

1. ~~**Push R36 + R37**~~ Done: R36–R39 pushed to `main` on 25 Dec, with the owner's approval.
2. **A full UI pass.** R36 fixed interaction states and contrast only. A full pass would cover:
   - layout and spacing;
   - a typography scale;
   - dish card density;
   - the long safety list on the review card;
   - loading, empty and error states;
   - phone layout details;
   - a screen-reader check.
3. **Closing note in the cart panel**, and whether a delivery time running past closing should be mentioned.
4. **Add-on suggestions:** whether we want them, given there's no pairing data.
5. **Update PD-27** in PROJECT_DECISIONS.md for D-02 (the owner or Codex).
6. ~~**The README's demo phrase "veg biryani under 300"** didn't fit `judge_veg` (Bengaluru)~~ Resolved in D-11.

## Template for new entries

```
## D-NN · <question the decision answers> (<round>)
**Request.** What the owner asked, or the problem, in their words where possible.
**Decision.** What we built.
**Why.** The reasoning, the data checked, the rules followed.
| Advantages | Disadvantages |
**Alternatives turned down.** Each with its reason.
**Not built yet.** And why.
**Where.** Files.
**Status.** built / verified locally / live.
```
