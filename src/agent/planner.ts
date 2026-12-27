// Local rule-based planner (R29): a deterministic GenieModel that needs no external AI service or key.
// It is NOT a language model. It maps a short English food request to one proposed action, the same contract
// an LLM adapter fills (src/agent/contract.ts). Every proposal is still validated by the controller
// (src/agent/genie.ts) and every commerce rule is still enforced by the MCP tools and domain. It sends nothing
// anywhere and sees only the projected ModelInput (message, short history, cart ids, choice ids).
// Opt in with GENIE_MODEL_PROVIDER=local (src/server/model.server.ts).
import type {GenieModel, ModelInput, Proposal} from './contract.ts'
import type {SearchRestaurantsInput} from '../domain/types.ts'

const NUMBERS:Record<string, number> = {one:1, a:1, an:1, single:1, two:2, couple:2, double:2, three:3, four:4, five:5,
  six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12, do:2, teen:3, char:4}
const ORDINALS:Record<string, number> = {first:0, '1st':0, second:1, '2nd':1, third:2, '3rd':2, fourth:3, '4th':3,
  fifth:4, '5th':4, sixth:5, seventh:6, eighth:7, last:-1, cheapest:-2, top:0}
// Dataset cuisines (twiggy_genie_v1/restaurants.json). Matching is by whole words.
const CUISINES:[RegExp, string][] = [
  [/\bbiryani/, 'Biryani'], [/\bchinese|noodles?|manchurian|fried rice/, 'Chinese'], [/\bdesserts?|sweets?|ice cream|mithai/, 'Desserts'],
  [/\bhealthy|salad|light/, 'Healthy'], [/\bnorth indian|punjabi|paneer|dal makhani|naan|roti/, 'North Indian'],
  [/\bseafood|fish|prawns?/, 'Seafood'], [/\bsouth indian|dosa|idli|vada|uttapam/, 'South Indian'],
  [/\bstreet food|chaat|pani ?puri|pav bhaji|vada pav|momos?/, 'Street Food'],
]
const FOOD_SOURCE = String.raw`\b(biryani|paneer|dal|dosa|idli|vada|chaat|pizza|burger|noodle|fried rice|momo|thali|curry|roll|wrap|sandwich|pasta|kebab|tikka|naan|roti|salad|soup|dessert|cake|ice cream|lassi|chicken|mutton|fish|prawn|egg|khichdi|pulao|manchurian|samosa|pav bhaji|gulab jamun|kulfi|halwa)(?:e?s)?\b`
const FOOD = new RegExp(FOOD_SOURCE)
const FOOD_ALL = new RegExp(FOOD_SOURCE, 'g')
// R33: an open browse question ("what's on the menu", "what do you have") is a suggestion search, not a dead end.
const BROWSE = /\b(?:menu|available|options|restaurants?|what (?:can|should) (?:i|we) (?:eat|have|order)|what to eat|recommend\w*|suggest\w*|popular|what (?:do|can) you (?:have|serve|offer)|what(?:'s| is) (?:good|there))\b/
// R33: "from <restaurant>" names a restaurant (dataset names are "Word Word N", e.g. "Spice House 64"). The name
// ends at punctuation, the end, or a limit/filler/question word. "I'm from <city>", "from the menu", "from you", places
// and cuisine phrases are not names. Only the user's own words are used; restaurant prose never reaches the planner.
const FROM_NAME = /(?<!\b(?:i'?m|i am|am|are|is|come|comes|coming)\s)\bfrom ([a-z][a-z0-9' ]{1,40}?)(?=[,.!?]|$|\s+(?:whatever|please|and|for|today|tonight|now|under|below|within|in|with|at|near|less|max|up|that|which|but|what|show|can|could|i|is|are|so|without|no)\b)/
const NOT_A_NAME = /^(?:the |a |any |some |your |my )?(?:menu|list|options?|you|there|here|home|work|office|anywhere|somewhere|nearby|near me|places?|restaurants?|outside|(?:south |north )?indian|chinese|street food|desserts?|healthy|seafood|biryani)(?: (?:places?|restaurants?|food|joints?|menu))?$/
function fromName(text:string) {
  const name = FROM_NAME.exec(text)?.[1].trim()
  return name && name.split(' ').length <= 4 && !NOT_A_NAME.test(name) ? name : undefined
}
const VAGUE = /^(?:(?:i want |i'd like |give me |get me |show me |order )?(?:something|anything|food|some food|whatever)(?: (?:nice|good|tasty|please|to eat))*|i'?m hungry|hungry|surprise me|hi|hello|hey)[.!?]*$/

function count(text:string):number|undefined {
  const m = /\b(\d{1,2})\b/.exec(text.replace(/₹\s*\d+|\d+\s*(?:rs|rupees|inr|min|mins|minutes|hours?)\b|under \d+|below \d+/g, ' '))
  if (m) return Number(m[1])
  for (const [w, n] of Object.entries(NUMBERS)) if (new RegExp('\\b' + w + '\\b').test(text) && !['a', 'an', 'do', 'teen', 'char'].includes(w)) return n
  return undefined
}
const amount = (text:string, re:RegExp) => { const m = re.exec(text); return m ? Number(m[1].replaceAll(',', '')) : undefined }
const dishIn = (text:string) => /\b(d\d{4})\b/i.exec(text)?.[1].toUpperCase()
const restaurantIn = (text:string) => /\b(r\d{3})\b/i.exec(text)?.[1].toUpperCase()

/** Which existing line an edit refers to: an explicit id, the only cart line, or none (ask). */
function cartLine(text:string, input:ModelInput) {
  const id = dishIn(text)
  if (id && input.cart.some(c => c.id === id)) return id
  if (input.cart.length === 1) return input.cart[0].id
  return undefined
}
function choiceFor(text:string, input:ModelInput) {
  const id = dishIn(text)
  if (id) return id
  if (!input.choices.length) return undefined
  for (const [w, i] of Object.entries(ORDINALS)) {
    if (!new RegExp('\\b' + w + '\\b').test(text)) continue
    if (i === -1) return input.choices.at(-1)!.id
    if (i === -2) return [...input.choices].sort((a, b) => a.price - b.price)[0].id
    return input.choices[i]?.id
  }
  if (/\b(it|that|this|one|that one|this one)\b/.test(text) && input.choices.length === 1) return input.choices[0].id
  return undefined
}

export function plan(input:ModelInput):Proposal {
  const text = input.message.normalize('NFKC').toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ').trim()
  if (!text || VAGUE.test(text)) return {tool:'clarify', slot:'request'}
  // R34: an order id typed in the message is passed on; the controller still checks it against the message and server.
  const orderId = /\b([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\b/.exec(text)?.[1]
  if (/\b(track|where is|where's|status)\b/.test(text)) return orderId ? {tool:'track_order', order_id:orderId} : {tool:'track_order'}
  if (/\bcancel\b/.test(text)) return orderId ? {tool:'request_cancel', order_id:orderId} : {tool:'request_cancel'}
  if (/\b(what'?s in|show|view|see|check) (?:my |the )?(cart|basket)\b|^(?:my )?cart\??$/.test(text)) return {tool:'view_cart'}

  // A bare portion count answers the controller's "How many portions of <dish> (D…) would you like to add?". No dish id:
  // the controller pairs it with the dish it asked about, or asks which dish if it asked nothing.
  const bare = /^(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?: portions?| plates?| please| of them)?[.!]?$/.exec(text)?.[1]
  if (bare) return {tool:'add_to_cart', quantity:/^\d/.test(bare) ? Number(bare) : NUMBERS[bare], mode:'add'}

  // Edits to existing lines.
  const quantity = count(text)
  if (/\b(remove|delete|drop|take out)\b/.test(text)) {
    const id = cartLine(text, input)
    return id ? {tool:'add_to_cart', dish_id:id, quantity:0, mode:'set'} : input.cart.length ? {tool:'clarify', slot:'dish'} : {tool:'view_cart'}
  }
  if (/\b(make it|make that|change (?:it|that|the quantity) to|set (?:it|quantity) to|i want|i need)\b.*\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/.test(text) &&
      !FOOD.test(text) && quantity !== undefined) {
    const id = cartLine(text, input)
    return id ? {tool:'add_to_cart', dish_id:id, quantity, mode:'set'} : {tool:'clarify', slot:'dish'}
  }
  if (/\b(less spicy|milder|not so spicy|less hot)\b/.test(text) && /\b(swap|replace|change|instead|something)\b/.test(text) && input.cart.length) {
    const id = cartLine(text, input)
    return id ? {tool:'swap_milder', dish_id:id} : {tool:'clarify', slot:'dish'}
  }

  // R34: a bare position answers the list just shown ("the first one", "second", "last option").
  if (input.choices.length && /^(?:the |that )?(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|seventh|eighth|last)(?: one| option| dish)?(?: please)?[.!]?$/.test(text)) {
    const id = choiceFor(text, input)
    if (id) return {tool:'add_to_cart', dish_id:id, quantity:1, mode:'add'}
  }
  // Selecting from shown options.
  if (/\b(add|take|pick|choose|select|get|want|i'll have|order|go with)\b/.test(text)) {
    const id = choiceFor(text, input)
    if (id) return {tool:'add_to_cart', dish_id:id, quantity:quantity ?? 1, mode:'add'}
  }

  // Review and checkout. The controller requires a separate "yes" after the preview.
  if (/\b(checkout|check out|place (?:the |my )?order|confirm (?:the |my )?order|preview|review (?:my |the )?order|proceed|that'?s all|done|order (?:it|this|that|now))\b/.test(text)) {
    const cap = amount(text, /\b(?:under|below|max(?:imum)?|within|up to|no more than)\s*(?:₹|rs\.?\s*|inr\s*)?(\d[\d,]*)(?![\d,])(?!\s*(?:min|mins|minutes|hours?|hrs?)\b)/)
    return cap !== undefined ? {tool:'preview_order', max_total:cap} : {tool:'preview_order'}
  }

  const restaurant = restaurantIn(text)
  if (restaurant) return {tool:'get_menu', restaurant_id:restaurant}

  // A food request: build search filters. Restrictions in the same message are also parsed by the controller.
  const args:SearchRestaurantsInput = {}
  // R54: (?![\d,]) stops backtracking: "within 45 minutes" once matched "4" as a ₹4 price cap.
  const cap = amount(text, /\b(?:under|below|less than|max(?:imum)?|up to|within|budget(?: of)?|no more than)\s*(?:₹|rs\.?\s*|inr\s*)?(\d[\d,]*)(?![\d,])(?!\s*(?:min|mins|minutes|hours?|hrs?)\b)/)
  if (cap !== undefined) args.max_price = cap
  const eta = amount(text, /\b(?:in|within|under)\s*(\d{1,3})\s*(?:min|mins|minutes)\b/)
  if (eta !== undefined) args.max_eta_minutes = eta
  if (/\b(veg|vegetarian|jain|pure veg)\b/.test(text) && !/\bnon[- ]?veg/.test(text)) args.veg_only = true
  if (/\b(spicy|hot|fiery|teekha)\b/.test(text) && !/\b(not|less|mild|no)\b.{0,8}\b(spicy|hot)\b/.test(text)) args.min_spice = 4
  const rating = amount(text, /\b(?:rated|rating|above)\s*(\d(?:\.\d)?)\s*(?:\+|stars?|or more)?/) ??
    amount(text, /\b(\d(?:\.\d)?)\s*(?:\+\s*)?(?:stars?|star rating|rating)\b/) ??
    amount(text, /\b(?:at least|minimum|min)\s*(\d(?:\.\d)?)\s*(?:stars?|rating)?(?![\d.]*\s*(?:₹|rs|rupees|min|mins|minutes))\b/)
  if (rating !== undefined && rating <= 5) args.min_rating = rating
  else if (/\b(best|top rated|highly rated|good rating)\b/.test(text)) args.min_rating = 4
  // Every dish word goes into one query; the server matches each word against dish, restaurant and cuisine names.
  // A cuisine filter is used only when no dish word is present (it would otherwise exclude, e.g., a biryani
  // served at a North Indian restaurant).
  const foods = [...new Set([...text.matchAll(FOOD_ALL)].map(m => m[1]))]
  // A named restaurant joins the query with any dish words not already in its name. The server requires every word to
  // match the dish name, restaurant name or cuisine, so "paneer from royal co 19" narrows to that restaurant's paneer.
  const from = fromName(text)
  if (from) args.query = [...foods.filter(f => !from.split(' ').includes(f)), from].join(' ')
  else if (foods.length) args.query = foods.join(' ')
  else {
    const cuisine = CUISINES.find(([re]) => re.test(text))
    if (cuisine) args.cuisine = cuisine[1]
  }
  if (!Object.keys(args).length) return BROWSE.test(text) ? {tool:'search_restaurants', args:{}} : {tool:'clarify', slot:'request'}
  return {tool:'search_restaurants', args}
}

export const createLocalPlanner = ():GenieModel => ({async decide(input, signal) { signal.throwIfAborted(); return plan(input) }})
