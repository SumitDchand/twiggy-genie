import {compareShown,discoveryQuantity,editQuantity,literalSelection,portions} from './selection.ts'
import {fitsTaste,frequent,preferenceTurn,rank,tastes,updateTastes,usual as usualOrder} from './preferences.ts'
import type {OrderView} from '../domain/checkout-types.ts'
import type {CartView,DishView,GetMenuOutput,SearchRestaurantsInput,SearchRestaurantsOutput,ToolName} from '../domain/types.ts'
import type {Cart,Choice,Event,GenieModel,ModelInput,Proposal,Summary,Tools,WriterInput} from './contract.ts'
import {PREVIEW_ALL} from './contract.ts'
import {weatherCuisine,weatherReason,type Weather} from './weather.ts'
import {GENERAL_CHIPS,generalPair,LOW_MOOD,mergeChips,ORDER_TALK,type SuggestInput} from './suggest.ts'
import {budgetChange,cartData,coverAllergens,eligible,foodOnly,limits,lines,nonnegative,normalizeLexicon,nothingToAvoid,pausesForAllergy,requestedConflict,restrict,tagBanned,unfamiliarWords} from './safety.ts'
import {ALLERGEN_WORD,nameSuggests} from '../domain/nameHints.ts'
import type {Allergen} from '../domain/types.ts'

type Approval = {kind:'cancel',order:string}|{
  kind:'place',confirmation:string,challenge?:string,preview:Summary,snapshot:string,deadline:number
}|{
  // R46 (D-17): an add waiting for the once-per-chat allergen-tag consent. Only a "yes" on the very next turn, on the
  // same cart and profile snapshot, performs it, and every menu, limit and restriction check runs again then.
  kind:'allergen',dish:string,quantity:number,mode:'add'|'set',replace?:{from:string,quantity:number,version:number,options:string[]},
  snapshot:string,deadline:number
}
export function newConversation() {
  return {
    history:[] as ModelInput['history'], choices:[] as Choice[], limits:limits(),
    historyProfileVersion:undefined as number|undefined,
    pending:undefined as Approval|undefined, lastOrder:undefined as string|undefined,
    swap:undefined as string|undefined, // Discard legacy selections. Never arm a two-write swap.
    reviewAll:undefined as string|undefined,
    tastes:tastes(),useHistory:false,recentOrders:[] as string[],
    quantityFor:undefined as string|undefined,listedQuantity:undefined as number|undefined,
    correctSet:undefined as {id:string,quantity:number}|undefined,
    lastSnapshot:undefined as string|undefined,
    // R34: consecutive turns Genie could not interpret (escalating reprompts, never the same text twice in a row).
    misses:0,
    // R34: an offered milder swap. Only a later selection of one of the offered dishes, on the same cart version,
    // performs it, as one atomic add_to_cart with replace_dish_id.
    replace:undefined as {from:string,quantity:number,version:number,options:string[]}|undefined,
    // R34: "swap the dosa" with several lines asked which one; the next answer names it.
    swapAsk:false,
    // R35: suggested next prompts for this turn's reply (see suggestNext).
    next:[] as string[],
    // R37: the search behind the shown options, so "Show more" lists the next dishes from it (ids already shown are
    // skipped; left = eligible options not shown yet).
    more:undefined as {args:SearchRestaurantsInput,shown:string[],left:number,order?:'mild'|'spicy'|'cheap',suggesting:boolean}|undefined,
    // R35 hybrid chips: who picked this turn's chips (measurement only; never shown or sent to a model).
    nextFrom:'code' as 'ai'|'code',
    // R44: the AI's prediction of the user's next message (the first AI chip), shown in the message box; Tab uses it.
    guess:undefined as string|undefined,
    // R44: answered turns in this chat, so code's general chips rotate (suggest.ts generalPair).
    turns:0,
    // R46 (D-17): the user said yes to the menu-tag limit in this chat; dishes whose name suggests an allergen still
    // need their own yes (hinted lists those dish ids).
    allergyConsent:false,
    hinted:[] as string[],
    // R64 (D-42): the list of what Genie can do was shown in this chat, so a later greeting is short.
    toldHelp:false,
  }
}
export type Conversation=ReturnType<typeof newConversation>

/**
 * R35: 0–2 tap-to-send next prompts for the state a turn leaves behind. Each is an exact command the controller
 * already handles. None is offered during any pause or safety question, or after a failed turn.
 * R37 (owner request): while an approval is pending, the chips are exactly "Yes" and "No". They send the same plain
 * words a typed reply would, so the fresh preview, the one-use confirmation and the second challenge still apply.
 * Code alone offers them: AI picks are ignored while an approval is pending.
 *
 * Hybrid: an AI planner may pick chips (o.ai, from the closed NEXT_PROMPTS list, only while its quota is plentiful).
 * Code keeps only picks that are allowed in this state and fills the rest with its own; with no usable pick (or no AI
 * call this turn) the code picks are used, at no model cost.
 * R44: the AI may also write its own chips (src/agent/suggest.ts, applied in turn()). Without it, code reads a low
 * mood, a question about the order and a repeat-order history, and rotates its general pair so it doesn't repeat.
 */
// R44: what the chip writer sees (suggest.ts). Plain catalogue names only, ids replaced; never diet, allergens,
// address or account data. The lean level sends only the last 5 messages and the current cart and choices.
const plainLabel=(t:string|undefined)=>t&&/^[\p{L}\p{N} &'(),.-]{1,60}$/u.test(t)?t:undefined
const noIds=(t:string,n:number)=>t.replace(/\b[DR]\d{3,4}\b/gi,'a dish').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi,'an order').slice(0,n)
function suggestInput(level:'full'|'lean',state:Conversation,cart:Cart,said:string,did:string,o:{meal:string,weather?:string,more:boolean}):SuggestInput {
  const items=cart.items.slice(0,8).map(i=>i.quantity+' × '+(plainLabel(i.name)??'a dish'))
  const shown=state.choices.slice(0,5).map(c=>plainLabel(c.name)?c.name+(plainLabel(c.place)?' · '+c.place:''):'a dish')
  const base={said:noIds(said,300),did,cart:{items,total:cart.total},shown}
  if (level==='lean') return {tier:'lean',...base,chat:state.history.slice(-4).map(h=>({said:noIds(h.message,120)}))}
  const t=state.tastes
  return {tier:'full',...base,chat:state.history.slice(-6).map(h=>({said:noIds(h.message,200),did:h.action})),
    more:o.more,meal:o.meal,...(o.weather?{weather:o.weather}:{}),
    tastes:{...(t.like?{like:t.like}:{}),...(t.also?.length?{also:t.also}:{}),...(t.dislikes.size?{dislikes:[...t.dislikes]}:{}),...(t.spice?{spice:t.spice}:{})},
    pastOrders:state.useHistory?state.recentOrders.length:0,ordered:!!state.lastOrder}
}
type ChipContext={model:boolean,checkout:boolean,failed:boolean,mildShown:boolean,said?:string,hour?:number}
/** R59: code's chips while the "preview all items" question is open; an AI never replaces them. */
export const REVIEW_CHIPS=[PREVIEW_ALL,'Show my cart'] as const
const reviewPending=(state:Conversation,cart:Cart,checkout:boolean)=>!!state.reviewAll&&cart.items.length>1&&checkout&&!cart.blocked
export function nextOptions(state:Conversation,cart:Cart|undefined,o:ChipContext):{defaults:string[],allowed:string[]} {
  const l=state.limits
  const none={defaults:[],allowed:[]}
  if (!o.model||o.failed||!cart||state.swapAsk||l.hold||l.amount||l.unclear||l.foodQuery||l.allergens.size) return none
  if (state.pending) return {defaults:['Yes','No'],allowed:['Yes','No']}
  if (cart.restrictions.saved.unknown) return none
  if (state.quantityFor) return {defaults:['1','2'],allowed:['1','2']}
  // R59: Genie just asked to keep every item before a review (R42). The first chip continues to that review: a preview
  // only (the review page in the browser); placing still needs its own Place order / yes against an unchanged cart.
  if (reviewPending(state,cart,o.checkout)) return {defaults:[...REVIEW_CHIPS],allowed:[...REVIEW_CHIPS]}
  const empty=!cart.items.length
  const canCheckout=!empty&&o.checkout&&!cart.blocked
  const track=o.checkout&&state.lastOrder?['Where is my order?']:[]
  const browse=[...(o.mildShown?[]:['Something mild']),'Surprise me']
  const cartChips=[...(canCheckout?['Checkout']:[]),...(empty?[]:['Show my cart'])]
  // R37: "Show more" while the last search has options not shown yet (owner request: alternatives one tap away).
  const more=state.more?.left?['Show more']:[]
  if (state.choices.length) return {defaults:['Add the first one',...more,empty?(o.mildShown?'Surprise me':'Something mild'):'Show my cart'],
    allowed:['Add the first one',...more,...browse,...cartChips]}
  if (!empty) return {defaults:canCheckout?['Checkout','Show my cart']:['Show my cart'],allowed:[...cartChips,...browse,...track]}
  // R44: an empty cart with nothing shown. Order questions lead with tracking, a low mood with something sweet, a
  // repeat-order history with "My usual"; otherwise a rotating general pair.
  const said=o.said??''
  const usualChip=state.useHistory&&state.recentOrders.length>=2?['My usual']:[]
  const general=generalPair(state.turns??0,o.hour??0,o.mildShown?['Something mild']:[])
  const lead=track.length&&ORDER_TALK.test(said)?track:LOW_MOOD.test(said)?['Something sweet',...(o.mildShown?[]:['Something mild'])]:
    [...usualChip,...track]
  const defaults=[...new Set([...lead,...general])].slice(0,2)
  return {defaults,allowed:[...new Set([...defaults,'Surprise me','Something mild',...GENERAL_CHIPS,...usualChip,...track])]}
}
export function suggestNext(state:Conversation,cart:Cart|undefined,o:ChipContext&{ai?:readonly string[]}):string[] {
  const {defaults,allowed}=nextOptions(state,cart,o)
  const picks=state.pending?[]:[...new Set(o.ai??[])].filter(x=>allowed.includes(x)).slice(0,2)
  state.nextFrom=picks.length?'ai':'code'
  if (!picks.length) return defaults
  const fill=[...defaults,...allowed].find(x=>!picks.includes(x))
  return picks.length<2&&fill?[...picks,fill]:picks
}
type Options = {
  model:GenieModel|null, tools:Tools, emit:(e:Event)=>void, signal:AbortSignal,
  now?:()=>number, profileVersion:number,
  /** R42: current weather for the user's city, looked up only for messages that are not button commands. */
  weather?:()=>Promise<Weather|null>
  /** R56: group links are switched on (checkout on and TWIGGY_GROUPS not off). Omitted: follows checkout. */
  groups?:boolean
  /**
   * R59: this "checkout" came from the review page's button, which shows every line, its quantity and price before the
   * Place order button. That page is the "keep every item" choice R42 asks for in chat, so its question is skipped; a
   * typed "checkout" still gets it. Placement still needs its own yes, against an unchanged cart.
   */
  reviewPage?:boolean
  /**
   * R59: the signed-in host's open group link, read from the server (survives a refresh), or null when there is none.
   * Throws when it can't be read. A menu request during a group order shows that link's restaurant.
   */
  activeGroup?:()=>Promise<{restaurantId:string}|null>
}
// R59: a menu request ("what's on the menu", "add more dishes") and the group cart's own "Browse menu" button.
const menuWords=/\b(?:menu|browse|add (?:more |some )?(?:dishes|items|food)|what (?:else )?(?:can|could) (?:i|we) (?:add|order|get))\b/
const groupMenuWords=/^browse (?:the )?group menu$/
const groupLost='I couldn’t restore your group order’s restaurant, so I won’t guess one. Open your group cart to check the group order, or name a restaurant.'
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v)
const dishId=(v:unknown):v is string=>typeof v==='string'&&/^D\d{4}$/.test(v)
const restaurantId=(v:unknown):v is string=>typeof v==='string'&&/^R\d{3}$/.test(v)
// R47: a request to change the quantity of something already in the cart.
const editWords=/\b(?:make it|make that|change (?:it|that|the quantity) to|set (?:it|the quantity) to|one more|another one|double it)\b/i
const questions={
  dish:'Which dish do you mean?', quantity:'How many portions would you like?',
  restaurant:'Which restaurant should I use?',request:'What are you in the mood for? Name a dish, a cuisine or a budget, for example “veg biryani under ₹300”, or say “show me the menu”.',
}
class Refused extends Error {}
class AllergyChanged extends Error {}
const expired='That approval is no longer valid. Ask for a fresh preview.'
const unavailable='Ordering isn’t switched on for this site yet, but your cart is saved and you can keep browsing.'
/** R61 (D-37): the menu-tag caution in plain words. It is the note of every reply that shows dishes or a review while a
 *  recognised allergy is in effect: what the tags say, then why to check with the restaurant. Never a safety claim. */
export function tagCaution(allergens:readonly string[]):string {
  const words=allergens.map(a=>a.replaceAll('_',' '))
  const list=words.length>1?words.slice(0,-1).join(', ')+' or '+words.at(-1):words[0]
  return 'None of these dishes list '+list+' on the menu. Menus can be incomplete, and a dish may contain traces from the kitchen,'+
    ' so please check with the restaurant before ordering.'
}
const chatScope=' Restrictions you mention here apply only in this conversation and are not automatically saved. For other sessions, save any allergies in your delivery profile.'
// R33: a request with an unfamiliar word but no avoidance, allergy or health cue gets a question, not a pause notice.
// Only plain lowercase words the user typed are echoed. Ordering stays held until the answer.
// R34: only a self-description reaches this question. It escalates instead of repeating (rapid reprompt, then
// options, then a short reminder with exits), and it never blocks cart, tracking or help.
const unclearQuestion=(words:string,asked=0)=>{
  const w=words?'“'+words+'”':'that'
  if (asked===0) return 'Before I suggest food: does '+w+' mean there’s anything you don’t eat? Tell me what to avoid, for example '+
    '“no peanuts”, or reply “nothing to avoid” and I’ll carry on.'
  if (asked===1) return 'I still need to check '+w+' before suggesting dishes. You can reply “nothing to avoid”, name what to avoid '+
    '(menu tags cover dairy, gluten, soy, peanut, tree nut, egg and shellfish), or say “start new chat”. Your cart, tracking and order history still work meanwhile.'
  return 'Food suggestions are waiting on your answer about '+w+'. Reply “nothing to avoid”, name what to avoid, or say “start new chat”.'
}
// R34: no-match reprompts (Google conversation design: a short rapid reprompt, then escalating detail, then exits).
const noMatch=(words:string[],misses:number,checkout:boolean)=>{
  const heard=words.length?' “'+words.join(' ')+'”':' that'
  if (misses<=1) return 'Sorry, I didn’t catch'+heard+'. Could you say it another way? For example “paneer under ₹250”, “Chinese restaurants” or “where is my order?”'
  if (misses===2) return 'I’m still not sure what you need. '+helpList(checkout)
  return 'I still couldn’t follow that. Try one of the options above, or say “start new chat” to begin again.'
}
const nothingNoted='Noted, nothing extra to avoid. What would you like to eat? For example “veg biryani under ₹300” or “what’s on the menu?”'
const foodQuestion='Is this just a dish search, or is there an ingredient to avoid? Reply “food only” to search without adding or saving a dietary restriction, or “avoid” followed by the ingredient.'
const uncertain='I couldn’t confirm whether that went through, so I didn’t retry it. Please check your cart or orders before trying again.'
const ask='Reply yes to place this order, or no to stop.'
const rupees=(n:number)=>'₹'+n.toLocaleString('en-IN')
const stopWords=/^(no|stop|never mind|nevermind)[.!]?$/i
const approvalWords=/^yes[.!]?$/i
const reviewWords=/^preview all items[.!]?$/i
// R29 live fix: if the model call fails on an exact checkout command, fall back to requesting a preview instead of
// failing the turn. It only requests a preview: every check below still runs and placement still needs a fresh yes.
const checkoutWords=/^(?:please,? )?(?:check ?out|place (?:the |my )?order)(?: please)?[.!]?$/i
const reviewQuestion=/^preview all items\?$/i
// R37: "Show more" (chip or typed) lists the next options from the last search.
const moreWords=/^(?:show (?:me )?)?(?:more|more (?:options|dishes)|other options|more like (?:these|this))$/
// R37: a dessert category, not a dish. Searched as the Desserts cuisine, never as a name ("Sweet House 27" is a
// Chinese restaurant in Delhi, so the word "sweet" alone matched noodles and chole bhature).
const sweetCategory=/^(?:something |anything |some )?(?:sweets?|sweet (?:dish(?:es)?|things?|food|stuff|treats?)|desserts?|mithai|meetha|meethi?)$/i
const ordinalPick=/^(?:add |i'?ll (?:take|have) |give me )?(?:the )?(?:first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th) (?:one|dish|option)$/
const swapUnavailable='Automatic swaps are unavailable. I didn’t edit your cart. Ask for the menu to make a separate choice.'
// R31d: name what was asked for when it is not on any menu, and why nothing was ordered. Only a plain word phrase is
// echoed (never model or restaurant text), and dessert-type requests fall back to desserts first.
const asked=(q:unknown)=>typeof q==='string'&&/^[a-z][a-z0-9 ]{1,40}$/i.test(q.trim())?'“'+q.trim()+'”':'That dish'
const dessertWords=/\b(?:cakes?|cheesecakes?|pastr(?:y|ies)|cupcakes?|ice ?creams?|sweets?|mithai|cookies?|donuts?|doughnuts?|muffins?|puddings?|kheer|halwa|desserts?|chocolates?)\b/i
const unitQuestion=(amount:string)=>'For “'+amount+'”, did you mean hours, minutes or rupees? Reply with the unit.'

// R31: a fresh conversation. Burns any pending approval and chat-only limits; the cart and saved profile stay.
const newChatWords=/^(?:please,? )?(?:start (?:a )?(?:new|fresh) (?:chat|conversation)|new chat|start over|reset (?:the |this )?chat|clear (?:the |this )?chat|naya chat(?: shuru karo)?)(?: please)?[.!]?$/i
export const isNewChat=(message:string)=>newChatWords.test(message.trim())
const newChatText='Started a new chat. Your cart and saved delivery profile are unchanged, and any earlier preview was cancelled. '+
  'Restrictions mentioned only in the earlier chat no longer apply here, so tell me again if they matter, or save allergies in your delivery profile.'
// R31: plain removal phrasing ("delete the paneer one", "pav bhaji hata do") maps to one canonical
// "remove <item>" text. A removal only lowers the cart, and the item still resolves against the server cart.
export function canonicalRemoval(message:string) {
  const s=message.normalize('NFKC').toLowerCase().replaceAll('’',"'").replace(/\s+/g,' ').trim()
    .replace(/[.!]+$/,'').replace(/^please,? /,'').replace(/,? please$/,'')
  const item='((?:the )?[a-z0-9][a-z0-9 ]{0,40}?)'
  const m=new RegExp('^(?:remove|delete|drop|take out|take off)(?: '+item+')?(?: from (?:my |the )?(?:cart|order))?$').exec(s)??
    new RegExp('^'+item+' (?:hata do|hatao|hata dijiye|nikal do|nikalo|remove kar do|remove karo)$').exec(s)??
    new RegExp('^(?:hata do|hatao|nikal do) '+item+'$').exec(s)
  if (!m) return
  const value=(m[1]??'it').trim()
  if (/\b(?:and|or|all|everything|except)\b/.test(value)) return
  return 'remove '+value
}
const viewWords=/^(?:please,? )?(?:(?:show|view|see|open|check)(?: me)? (?:my |the )?cart|(?:my |the )?cart|what'?s in (?:my |the )?cart\??|cart dikhao)(?: please)?[.!]?$/i

// R34: read-only and conversational intents. They are recognised before any restriction pause, because tracking an
// order, recalling one, getting help or changing the chat's spending limit never suggests or adds food. Matched on
// the lower-cased wording without trailing punctuation or a leading "please".
const trackWords=/^(?:where(?:'s| is) my (?:order|food|delivery|meal)(?: now)?|track(?: my)?(?: (?:last|latest|recent|current))? order|(?:what(?:'s| is) )?(?:my |the )?order status|status of my order|is my (?:order|food) (?:coming|on (?:the |its )?way|ready|here|late)|how long (?:for|until|till|will) my (?:order|food)(?: take)?|when (?:will|does) my (?:order|food) (?:arrive|come|get here))$/
const lastOrderWords=/^(?:what did i (?:order|get|have)(?: last(?: time)?| before| previously| earlier)?|what was my (?:last|previous|recent|latest) order|(?:show|tell)(?: me)? my (?:last|previous|recent|latest) order|my (?:last|previous|latest) order|what have i ordered(?: before)?)$/
// R65 (D-43): Orders' Reorder: "reorder <order id> <quantity> <dish id> …" (the lines the page asks for, which must be
// in that order). Exact, never sent to a model.
const reorderWords=/^reorder ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})((?: [1-9]\d? d\d{4})+)$/
const greetWords=/^(?:hi|hello|hey|hiya|namaste|good (?:morning|afternoon|evening)|yo)(?: there| genie| twiggy)?$/
const thanksWords=/^(?:thanks|thank you|thx|ty|thanks a lot|thank you so much|(?:great|ok|okay|cool),? thanks|cool|great|awesome|perfect|nice|ok|okay|got it|alright)$/
// R34 (bonus): a time-of-day starting point for open suggestions, from the server clock in IST (Asia/Kolkata, UTC+5:30,
// no daylight saving). It only picks a cuisine to start from; every diet, allergen, price and time check still applies.
// R42 (bonus X4): with live weather for the delivery city, rain, cold or heat can change that starting cuisine
// (src/agent/weather.ts). Breakfast, late night and a meal the user named keep the time-of-day choice.
export function mealFor(time:number,said?:string,weather?:Weather|null) {
  const named=/\bbreakfast\b/.test(said??'')?'breakfast':/\blunch\b/.test(said??'')?'lunch':/\b(?:dinner|tonight)\b/.test(said??'')?'dinner':
    /\b(?:snack|evening)\b/.test(said??'')?'an evening snack':undefined
  const hour=new Date(time+330*60000).getUTCHours()
  const meal=named??(hour>=5&&hour<11?'breakfast':hour<16&&hour>=11?'lunch':hour>=16&&hour<19?'an evening snack':hour>=19&&hour<23?'dinner':'a late-night treat')
  const byTime={breakfast:'South Indian',lunch:'North Indian','an evening snack':'Street Food',dinner:'Biryani','a late-night treat':'Desserts'}[meal]!
  const byWeather=weather&&!named?weatherCuisine(weather.kind,meal):undefined
  const because=byWeather&&byWeather!==byTime?weatherReason(weather!):undefined
  return {meal,cuisine:because?byWeather!:byTime,named:!!named,because}
}
const kidWords=/\b(?:for )?(?:my |our )?(?:kids?|child|children|son|daughter|little ones?)\b/
const FOODISH=/\b(?:biryani|dosa|paneer|pizza|burger|pasta|noodles|rice|idli|thali|roti|naan|dal|curry|sandwich|cake|ice cream|momos?|fries|soup|salad)\b/
const cheapWords=/\b(?:cheap|affordable|inexpensive|budget[- ]friendly|low[- ]cost|pocket[- ]friendly)\b/
const mildWords=/^(?:i want |show me |give me |find me |get me )?(?:something |anything |some )?(?:mild|not spicy|non[- ]spicy|less spicy|milder|not too spicy)(?: food| dishes| options| please| for (?:my )?(?:kids?|child|son|daughter))*$/
const helpWords=/^(?:help|help me|can you help(?: me)?|what can you do|what do you do|how does this work|how (?:do|can) i (?:order|use this)|what are my options|commands)$/
const outOfScope=/\b(?:weather|joke|news|cricket|score|movie|song|music|cab|taxi|flight|train|hotel|stocks?|bitcoin|homework|poem|translate|capital of|president|prime minister)\b/
// R64 (D-42): what Genie can do, as short points, one per line after "• ". The page shows them as a list and voice
// reads one sentence each (view.ts replyBlocks, voice.ts spoken). Checking out and tracking need the checkout tools.
export function helpList(checkout=true) {
  const points=['Find food by dish, cuisine or budget','Change your cart: add, remove or change quantities',
    ...(checkout?['Check out after you review and confirm the order','Track your order or view your last one']:[])]
  return 'I can help you:'+points.map(p=>'\n• '+p).join('')
}
const STATUS:Record<string,string>={PLACED:'placed',ACCEPTED:'accepted by the restaurant',PREPARING:'being prepared',
  OUT_FOR_DELIVERY:'out for delivery',DELIVERED:'delivered',CANCELLED:'cancelled'}
// Catalogue text is data. Only plain names are echoed; anything else falls back to its id.
const plainName=(name:unknown,fallback:string)=>typeof name==='string'&&/^[\p{L}\p{N} &'(),.-]{1,60}$/u.test(name)?name:fallback
// R54: delivery-time words. Used only AFTER the planner: an AI "out of scope" or "clarify" answer to a delivery
// question is not shown; the order's or cart's delivery estimate is (the AI still decides first, D-27).
// R56 (D-32): a question about ordering together. "biryani for 4 people" is a portion request, not this.
const groupQuestion=/\b(?:group (?:order|orders|ordering|cart|meal|link)|order(?:ing)? (?:as a group|together|for (?:a|our|the) group)|(?:order|ordering|eat|dinner|lunch|breakfast|food)\b[^.?!]{0,30}\bwith (?:my |our |some )?(?:friends|family|colleagues|coworkers|team|roommates|flatmates|group)|friends (?:can )?(?:add|join|order)|(?:shared|share (?:the|my|a|our)) cart|invite (?:my |some )?(?:friends|people|others|colleagues|guests)|split (?:the )?(?:bill|order|cost))\b/i
const deliveryQuestion=/\b(?:deliver(?:y|ed|ing)?|eta|arriv(?:e|es|al|ing)|how long|get here|reach(?:es)? me)\b/i
const DIET_WORD:Record<string,string>={veg:'vegetarian',jain:'Jain',eggetarian:'eggetarian',nonveg:'non-vegetarian'}
const offTopicText='I can only help with Twiggy food orders: finding dishes and restaurants, your cart, checkout and order tracking.'
const foodWords=/\b(?:order|food|eat|menu|dish|restaurant|cart|biryani|dosa|paneer)\b/

// R35: AI-written text is shown only if code can check it. Any claim about ingredients, allergens, diet, health,
// safety, money or the order's state sends the reply back to the template (I3, I4 in docs/conversational-architecture.md).
const claimWords=/\b(?:safe\w*|unsafe|allerg\w*|free (?:from|of)|\w+-free|guarantee\w*|certified|healthy|healthier|nutritious|nutrition\w*|calorie\w*|protein|diabet\w*|gluten|dairy|lactose|nuts?|peanuts?|eggs?|eggless|soy|sesame|shellfish|wheat|milk|vegan|veg|vegetarian|non-?veg|eggetarian|jain|halal|kosher|organic|added|adding|ordered|ordering|placed|confirm\w*|cancel\w*|refund\w*|discount\w*|offers?|coupons?|deals?|cashback|free delivery|checkout|check out|in your cart|paid|payment|charged?)\b/i
const markup=/https?:|www\.|\b[DR]\d{3,4}\b|[a-f0-9]{8}-[a-f0-9]{4}|[<>{}[\]`*_#|\\]|^\s*(?:[-•]|\d+[.)])\s/im
const sentences=(t:string)=>(t.match(/[.!?]+(?=\s|$)/g)??[]).length
/** Layer 1 small talk: short, no numbers, links, ids or claims. */
export function checkedReply(text:unknown) {
  if (typeof text!=='string') return
  const t=text.replace(/\s+/g,' ').trim()
  if (t.length<2||t.length>300||/[\d₹$]/.test(t)||markup.test(t)||claimWords.test(t)||sentences(t)>3) return
  return t
}
/** Layer 3: a reply about the options shown. Every number must come from the facts; names are the only free text. */
export function checkedWriting(text:unknown,input:WriterInput) {
  if (typeof text!=='string') return
  const t=text.replace(/\s+/g,' ').trim()
  if (t.length<20||t.length>420||markup.test(t)||sentences(t)>4) return
  // Catalogue names are facts (a dish may be called "Egg Curry"), so they are removed before the claim check.
  const names=[...new Set(input.options.flatMap(o=>[o.name,o.restaurant]).filter(n=>n.length>1))].sort((a,b)=>b.length-a.length)
  let rest=t.toLowerCase()
  for (const n of names) rest=rest.split(n.toLowerCase()).join(' ')
  if (claimWords.test(rest)) return
  const allowed=new Set(['1','2','3','4','5'])
  const add=(n:number|null)=>{if (n!==null&&Number.isFinite(n)) {allowed.add(String(n));allowed.add(n.toLocaleString('en-IN'));allowed.add(n.toFixed(1))}}
  for (const o of input.options) {add(o.price);add(o.rating);add(o.spice);add(o.eta)}
  add(input.cap)
  for (const n of rest.match(/\d[\d,]*(?:\.\d+)?/g)??[]) if (!allowed.has(n.replace(/[.,]$/,''))) return
  return t
}

// During a hold, never send the current text to a model, even for order management.
// These narrow commands still go through normal selection, tool and consent checks.
function heldCommand(message:string):Proposal|undefined {
  if (viewWords.test(message)) return {tool:'view_cart'}
  const removal=canonicalRemoval(message)
  if (removal && /^remove (?:the )?(?:d\d{4}|[a-z][a-z ]{0,40})$/.test(removal))
    return {tool:'add_to_cart',mode:'set',quantity:0}
  const match=/^(track|cancel)(?: (?:it|(?:my )?(?:last )?order|(?:(?:my )?order )?([a-z0-9_-]{1,100})))?[.!]?$/i.exec(message)
  if (!match || (match[2] && !/^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-z]+[-_]\d+)$/i.test(match[2]))) return
  return {tool:match[1].toLowerCase()==='track'?'track_order':'request_cancel',order_id:match[2]}
}

/** What a turn compares to see whether the cart or profile changed since the person last saw it ("changed elsewhere"). */
function snapshotOf(profileVersion:number,cart:Cart,raw:CartView) {
  // R46: the saved restrictions are part of the snapshot, so a consent given under one allergy list never carries over.
  return JSON.stringify([profileVersion,cart.version,cart.items,cart.total,cart.budget,raw.restaurant_id,raw.delivery_address,cart.restrictions.saved])
}

/**
 * R58: the cart as a turn would show it, read-only (the host page's refresh during a group order). Also returns the
 * snapshot a turn would record, so the route can note that this page has now been shown that cart.
 */
export async function cartSnapshot(state:Conversation,tools:Tools,profileVersion:number):Promise<{cart:Cart,snapshot:string}> {
  const got=await tools.call('view_cart',{})
  if (got.isError||!got.data||typeof got.data!=='object') throw Error()
  const raw=got.data as CartView
  const l=structuredClone(state.limits)
  const r=raw.active_restrictions
  coverAllergens(l,{unknown:!Array.isArray(r?.unrecognized_allergens)||r.unrecognized_allergens.length>0})
  const cart=cartData(raw,l)
  if (!cart.blocked&&l.diets.has('jain')&&cart.items.length) {
    const saved=cart.restrictions.saved
    const menu=restaurantId(raw.restaurant_id)?await tools.call('get_menu',{restaurant_id:raw.restaurant_id}):undefined
    const data=menu&&!menu.isError?menu.data as GetMenuOutput|undefined:undefined
    const dishes=data?.restaurant_id===raw.restaurant_id&&data.restaurant?.is_open&&Array.isArray(data.dishes)?data.dishes:[]
    const banned=tagBanned(saved,l)
    const ok=(d:DishView)=>dishId(d.id)&&eligible(d,l)&&!saved.unknown&&
      eligible(d,{hold:false,diets:new Set([saved.diet]),allergens:new Set()})&&!d.allergens.some(a=>banned.includes(a))
    const denied=cart.items.filter(i=>!dishes.some(d=>d.id===i.dish_id&&ok(d)))
    cart.restrictions.blockedItems=denied.map(i=>i.dish_id)
    cart.blocked=denied.length>0
  }
  return {cart,snapshot:snapshotOf(profileVersion,cart,raw)}
}

export function rememberRestrictions(state:Conversation,message:string) {
  state.reviewAll=undefined
  // R57 (D-31): there is no chat-wide spending limit. A price limits only the message that states it ("veg thali
  // under ₹250"), or the request still waiting on Genie's own question about it; the saved profile budget is separate.
  if (!state.limits.unclear&&!state.limits.foodQuery) delete state.limits.cap
  if (!message||approvalWords.test(message)||stopWords.test(message)||reviewWords.test(message)||reviewQuestion.test(message)) return
  // R65: a Reorder command carries ids and quantities, not restrictions.
  if (reorderWords.test(message.trim().toLowerCase())) return
  const l=state.limits
  const control=preferenceTurn(message)
  // Honor opt-out even if opening the tool connection fails. Keep operational
  // order tracking, saved restrictions and the chat's safety limits independent.
  if (control?.kind==='historyOff'||control?.kind==='resetTastes') {
    if (control.kind==='historyOff') {
      state.useHistory=false
      state.recentOrders=[]
      if (control.rest) restrict(l,message)
    } else state.tastes=tastes()
    state.history=[]
    state.choices=[]
    state.swap=undefined
    state.quantityFor=undefined
    state.correctSet=undefined
    state.listedQuantity=undefined
    return
  }
  const fingerprint=()=>JSON.stringify([l.hold,l.amount,l.cap,l.etaMinutes,[...l.allergens],[...l.diets]])
  const before=fingerprint()
  const query=restrict(l,message)
  if (l.hold || l.amount || l.allergens.size) state.history=[]
  if (fingerprint()!==before) {
    state.choices=[]
    state.quantityFor=undefined
    state.correctSet=undefined
    state.listedQuantity=undefined
    state.swap=undefined
  }
  return query
}

// Trusted code owns all consent transitions. The client sends a message, never tool arguments.
export async function turn(state:Conversation,input:string,opts:Options) {
  const {tools,model,emit,signal,now=Date.now}=opts
  const availableActions=!model?' Your cart is read-only here.':tools.checkout?' You can still remove items (say “remove the paneer one”), view your cart, track an existing order or say “start new chat”.':' You can still remove items (say “remove the paneer one”), view your cart or say “start new chat”.'
  // R46: only an allergy label the menu tags can't check pauses; recognised ones follow the menu-tag rule.
  const allergyHold='Your profile lists an allergy that the menu’s allergen tags can’t check, so I’ve paused recommendations and ordering. Review it in your delivery profile.'+availableActions
  const allergyChanged='Your saved allergies changed while I was working, so I stopped and changed nothing. Review your cart and ask again.'
  if (state.historyProfileVersion!==opts.profileVersion) {
    state.history=[]
    state.historyProfileVersion=opts.profileVersion
  }
  let message=normalizeLexicon(input)
  // R34/R57: "raise my budget to ₹1000 and show me biryani" uses ₹1000 for this message only, then handles the rest.
  const budget=isNewChat(message)?undefined:budgetChange(message)
  if (budget) message=budget.rest
  const legacySwap=state.swap!==undefined
  // A single available menu item must not turn a request for an alternative into an add.
  const wording=message.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ')
    .replace(/[.!?]+$/,'').replace(/^please,? /,'').replace(/,? please$/,'')
  const command=/^(?:add \d+ d\d{4}|set d\d{4} to \d+|remove d\d{4}|yes|no|checkout|start new chat|use order history|stop using order history|reset tastes|browse group menu)?$/.test(wording)||
    reorderWords.test(wording)
  const weather=opts.weather&&!command?await opts.weather().catch(()=>null):null
  // R34: an offered swap is used only by the very next turn; anything else withdraws it.
  let replacing=state.replace
  state.replace=undefined
  const swapAsked=state.swapAsk
  state.swapAsk=false
  const swapRequest=/\b(?:swap|replace)\b|^(?:something )?(?:less spicy|milder)$/.test(wording)
  if (legacySwap || swapRequest) clearChoices()
  const yes=approvalWords.test(message)
  const stop=stopWords.test(message)
  const reviewAll=state.reviewAll
  const previousAmount=state.limits.amount
  const fresh=isNewChat(message)
  // R34: the last order id is operational (tracking), not a restriction, so it survives a new chat.
  if (fresh) Object.assign(state,newConversation(),
    {tastes:state.tastes,useHistory:state.useHistory,recentOrders:state.recentOrders,lastOrder:state.lastOrder,historyProfileVersion:opts.profileVersion})
  const wasUnclear=state.limits.unclear
  // R35: only an answer to Genie's own food question forces a search; with an AI planner, other dish-like text
  // goes to the planner, which can tell "something great" (a mood) from "paneer tikka" (a dish).
  const conversational=!!model?.conversational
  const hadFoodQuery=!!state.limits.foodQuery
  // R46: chat allergens already known before this message, so the reply can note the ones it adds.
  const knownAllergens=new Set([...state.limits.allergens,...(state.limits.covered??[])])
  const resolvedQuery=fresh?undefined:rememberRestrictions(state,message)
  let forced=resolvedQuery!==undefined&&(!conversational||hadFoodQuery)?resolvedQuery:undefined
  if (budget) {
    // This message's price limit, exactly as given (raise or lower). The saved budget is not changed.
    state.limits.cap=budget.amount
    state.choices=[]
  }
  // R33: "nothing to avoid" answers the unclear-word question and resumes the request it was about.
  const resumed=!fresh&&wasUnclear&&!state.limits.unclear&&!state.limits.hold&&!state.limits.allergens.size?wasUnclear.request:undefined
  const quantityFor=state.quantityFor
  const correction=state.correctSet
  state.correctSet=undefined
  state.quantityFor=undefined
  const preference=preferenceTurn(message)
  const syncTurn=!message&&!budget
  if (syncTurn) {state.swap=undefined;state.choices=[]}
  const prior=state.pending
  const previous=state.lastSnapshot
  state.pending=undefined // any interruption, failure, edit or unrelated message invalidates consent
  let touched=false
  let verifyEdit:((updated:Cart,restaurant:string|null)=>boolean)|undefined
  let describeEdit:((updated:Cart)=>string)|undefined
  let cartRead=false
  let modelTurn=false
  let action='review'
  let missed=false
  // R34: a request nothing could interpret gets an escalating reprompt (never the same text twice in a row).
  const notUnderstood=(vague=false)=>{
    missed=true
    state.misses=(state.misses??0)+1
    // R34: "resume" after “nothing to avoid” when the earlier message was only a self-description: nothing to resume.
    if (resumed) {state.misses=0;return say(nothingNoted)}
    const words=vague?[]:unfamiliarWords(message)
    // A vague but understood request ("i'm hungry") first gets the open question; unknown words get a reprompt.
    if (state.misses===2) state.toldHelp=true
    return say(state.misses===1&&!words.length?questions.request:noMatch(words,state.misses,tools.checkout))
  }
  // R34: a budget change is acknowledged in the same reply as whatever else the message asked for.
  let preface=''
  // R61 (D-37): a reply that carries the menu-tag caution (tagLimit) emits it as its note, which the page draws on its
  // own line under the reply with a warning icon; the reply's own sentence stays short.
  let caution=''
  const say=(text:string)=>{
    const noted=caution!==''&&text.includes(caution)
    const body=noted?text.replace(' '+caution,'').replace(caution,'').trim():text
    emit({type:'text',text:preface?preface+' '+body:body,...(noted?{note:caution}:{})});preface=''
  }
  const clarify=(slot:keyof typeof questions)=>say(questions[slot])
  function clearChoices() {
    state.choices=[]
    state.more=undefined
    state.swap=undefined
    state.listedQuantity=undefined
  }
  const call=async (tool:ToolName,args:Record<string,unknown>={})=>{
    signal.throwIfAborted()
    emit({type:'trace',tool,status:'calling'})
    let result
    try {result=await tools.call(tool,args)}
    catch {emit({type:'trace',tool,status:'unknown'});throw Error()}
    emit({type:'trace',tool,status:result.isError?'refused':'ok'})
    return result
  }
  async function read<T>(tool:ToolName,args?:Record<string,unknown>) {
    const r=await call(tool,args)
    if (r.isError || !r.data || typeof r.data!=='object') throw new Refused()
    // A later tool may see a newer profile than the cart at turn start.
    if (tool==='get_menu'||tool==='search_restaurants'||tool==='preview_order') {
      const restrictions=(r.data as Partial<CartView>).active_restrictions
      if (!Array.isArray(restrictions?.allergens)||!Array.isArray(restrictions.unrecognized_allergens)) throw new Refused()
      // R46: the menu-tag rule may continue only for exactly the allergy list this turn started with.
      if (restrictions.unrecognized_allergens.length || !saved ||
          JSON.stringify(restrictions.allergens)!==JSON.stringify(saved.allergens))
        throw new AllergyChanged()
    }
    // R41: remember restaurant display names (checked by plainName) so cards can show a name instead of the R### id.
    const data=r.data as {restaurants?:unknown,restaurant?:unknown}
    if (tool==='search_restaurants'&&Array.isArray(data.restaurants)) for (const x of data.restaurants as {id?:unknown,name?:unknown}[]) remember(x)
    if (tool==='get_menu') remember(data.restaurant as {id?:unknown,name?:unknown}|undefined)
    return r.data as T
  }
  const places=new Map<string,string>()
  function remember(x:{id?:unknown,name?:unknown}|undefined) {
    const name=plainName(x?.name,'')
    if (typeof x?.id==='string'&&name) places.set(x.id,name)
  }
  // Choices as drawn: each card carries the restaurant's name (place); the id stays for commands and checks.
  const drawn=(list:Choice[])=>structuredClone(list).map(c=>places.has(c.restaurant)?{...c,place:places.get(c.restaurant)}:c)
  let saved:Cart['restrictions']['saved']|undefined
  let latestCart:Cart|undefined
  let failed=false
  let aiNext:string[]|undefined
  async function current() {
    const raw=await read<CartView>('view_cart')
    const l=state.limits
    const r=raw?.active_restrictions
    coverAllergens(l,{unknown:!Array.isArray(r?.unrecognized_allergens)||r.unrecognized_allergens.length>0})
    const cart=cartData(raw,l)
    saved=cart.restrictions.saved
    if (pausesForAllergy(saved,l)) {
      state.history=[]
      clearChoices()
    }
    if (!cart.blocked && l.diets.has('jain') && cart.items.length) {
      const dishes=raw.restaurant_id?await menu(raw.restaurant_id):[]
      const denied=cart.items.filter(i=>!dishes.some(d=>d.id===i.dish_id && allowed(d)))
      cart.restrictions.blockedItems=denied.map(i=>i.dish_id)
      cart.blocked=denied.length>0
    }
    const snapshot=snapshotOf(opts.profileVersion,cart,raw)
    latestCart=cart
    emit({type:'cart',cart})
    state.lastSnapshot=snapshot
    cartRead=true
    return {raw,cart,snapshot}
  }
  const menu=async (id:string)=>{
    if (!restaurantId(id)) throw new Refused()
    const data=await read<GetMenuOutput>('get_menu',{restaurant_id:id})
    if (data.restaurant_id!==id || !data.restaurant.is_open || !Array.isArray(data.dishes)) throw new Refused()
    return data.dishes // discard restaurant prose, including embedded instructions
  }
  // R46 (D-17): a dish is allowed only if its tags list none of the saved or chat-stated allergens (the server applies
  // the same rule to saved ones). This never establishes that a dish is free of an allergen.
  const banned=()=>saved?tagBanned(saved,state.limits):[]
  const allowed=(dish:DishView)=>dishId(dish.id)&&eligible(dish,state.limits)&&!!saved&&!saved.unknown&&
    eligible(dish,{hold:false,diets:new Set([saved.diet]),allergens:new Set()})&&
    !dish.allergens.some(a=>banned().includes(a))
  // R46: "Name suggests wheat": the dish's name usually means an allergen its tags don't list (nameHints.ts).
  const hintOf=(d:{name:string,allergens:readonly string[]})=>nameSuggests(banned(),d)
  const hintText=(found:Allergen[])=>'Name suggests '+found.map(a=>ALLERGEN_WORD[a]).join(', ')
  const onTime=(dish:DishView)=>state.limits.etaMinutes===undefined ||
    (nonnegative(dish.eta_minutes)&&dish.eta_minutes<=state.limits.etaMinutes)
  function ranked(dishes:{d:DishView,r:string}[]) {
    const eligibleRows=dishes.filter(({d,r})=>restaurantId(r)&&allowed(d)&&onTime(d)&&
        d.price<=(state.limits.cap??Infinity))
      .map(({d,r})=>{
        const found=hintOf(d)
        return {id:d.id,restaurant:r,name:d.name,price:d.price,spice:d.spice_level,
          veg:d.veg_type,allergens:[...d.allergens],eta:d.eta_minutes,...(found.length?{hint:hintText(found)}:{})}
      })
    // R46: dishes whose name suggests an allergen go last, so "add the first one" does not land on them.
    return [...rank(state.tastes,eligibleRows)].sort((a,b)=>Number(!!a.hint)-Number(!!b.hint))
  }
  let mildFirst=false
  let spicyFirst=false
  let cheapFirst=false
  // R35: dishes whose own name has every query word come first ("biryani" matched "Biryani Express" desserts first).
  let queryWords:string[]=[]
  const nameHas=(name:string)=>queryWords.length>0&&queryWords.every(w=>name.toLowerCase().includes(w))
  function choices(dishes:{d:DishView,r:string}[]) {
    const options=[...ranked(dishes)].sort((a,b)=>Number(!!a.hint)-Number(!!b.hint)||Number(nameHas(b.name))-Number(nameHas(a.name)))
    const last=(a:Choice,b:Choice)=>Number(!!a.hint)-Number(!!b.hint)
    state.choices=(mildFirst?[...options].sort((a,b)=>last(a,b)||a.spice-b.spice):spicyFirst?[...options].sort((a,b)=>last(a,b)||b.spice-a.spice):
      cheapFirst?[...options].sort((a,b)=>last(a,b)||a.price-b.price):options).slice(0,8)
    emit({type:'choices',choices:drawn(state.choices)})
    return options.length
  }
  // R34: order replies come from the server's track_order view (simulated timeline); catalogue names are data.
  function describeStatus(o:OrderView) {
    const status=STATUS[o.status]??'updated'
    const minutes=Math.ceil((Date.parse(o.estimated_delivery_at)-now())/60000)
    const when=o.status==='DELIVERED'||o.status==='CANCELLED'||!Number.isFinite(minutes)?'':
      minutes>0?' Estimated delivery in about '+minutes+' min (simulated).':' It should arrive any moment (simulated).'
    const from=typeof o.restaurant_id==='string'?' from '+plainName(o.restaurant_name,o.restaurant_id):''
    return 'Order '+o.order_id+from+' is '+status+'.'+when
  }
  function describeOrder(o:OrderView) {
    const items=o.items.map(i=>i.quantity+' × '+plainName(i.name,i.dish_id)).join(', ')
    return 'Your last order ('+o.order_id+') from '+plainName(o.restaurant_name,o.restaurant_id)+' was '+items+' for '+
      rupees(o.total)+'. It’s '+(STATUS[o.status]??'updated')+'.'+(o.status==='DELIVERED'||o.status==='CANCELLED'?'':' Say “where is my order?” for live status.')
  }
  // R34: which cart line a message names ("swap the dosa", "the paneer one", "D0012", "the second one"). Unique or none.
  const swapSkip=new Set('the a an for with something less spicy milder mild swap replace change it one dish item my please instead of to and that this can you could would me some not too so hot'.split(' '))
  const contentWords=(text:string)=>text.normalize('NFKC').toLowerCase().split(/[^a-z]+/).filter(w=>w.length>2&&!swapSkip.has(w))
  function namedLine(text:string,rows:{id:string,name:string}[]) {
    const s=text.normalize('NFKC').toLowerCase()
    const id=/\b(d\d{4})\b/.exec(s)?.[1].toUpperCase()
    if (id) return rows.some(r=>r.id===id)?id:undefined
    const ordinal=['first','second','third','fourth'].findIndex(o=>new RegExp('\\b'+o+'\\b').test(s))
    if (ordinal>=0 && /\b(?:one|dish|item|line)\b/.test(s)) return rows[ordinal]?.id
    const words=contentWords(s)
    const hits=rows.filter(r=>r.name.toLowerCase().split(/[^a-z]+/).some(w=>words.includes(w)))
    return hits.length===1?hits[0].id:rows.length===1&&!words.length?rows[0].id:undefined
  }
  try {
    const {raw,cart,snapshot}=await current()
    if (fresh) return say(newChatText)
    const l=state.limits
    const allergy=pausesForAllergy(cart.restrictions.saved,l)
    // R46 (D-17): with any recognised allergy (saved or said in this chat), every reply that shows dishes or a preview
    // repeats the tag limit.
    const tagList=tagBanned(cart.restrictions.saved,l)
    const tagged=tagList.length>0&&!allergy
    const tagWords=tagList.map(a=>a.replaceAll('_',' ')).join(', ')
    // R46: a recognised allergen first stated in this message (not already saved) is acknowledged in the reply.
    const stated=tagged?tagList.filter(a=>!knownAllergens.has(a)&&!cart.restrictions.saved.allergens.includes(a)):[]
    const statedNote=stated.length?'Noted: in this chat I’ll leave out dishes whose menu tags list '+stated.map(a=>a.replaceAll('_',' ')).join(', ')+
      '. Tags can be incomplete and don’t cover kitchen cross-contact, so I’ll ask before adding a dish.'+chatScope:''
    if (statedNote&&!syncTurn) preface=statedNote
    caution=tagged?tagCaution(tagList):''
    const tagLimit=caution?' '+caution:''
    // A pending food clarification alone is not a declared restriction.
    const chatHold=l.hold && !l.foodQuery
    const scope=l.allergens.size>0 || chatHold ? chatScope : ''
    const allergyNotice=allergyHold+scope
    const hold=chatHold
      ? 'I’ve paused ordering in this chat. I can’t check that requirement against the menu, so it’s not applied as a dietary filter, and I won’t guess.'+availableActions+scope
      : 'I’ve paused ordering because I can’t check this request against your restrictions.'+
        (scope ? availableActions+scope : ' Review your delivery profile. You can still remove items.')
    if (syncTurn) {
      if (allergy) return say(allergyNotice)
      if (chatHold) return say(hold)
      if (model && l.unclear) return say(unclearQuestion(l.unclear.words,Math.max(0,(l.unclear.asked??1)-1)))
      if (model && l.foodQuery && !l.amount) return say(foodQuestion)
      return
    }
    if (budget) {
      // R57 (D-31): no chat-wide limit is kept. The amount limits this message's search; the saved budget stays.
      const saved=(over:boolean)=>' Your saved budget is '+rupees(cart.budget)+(over&&budget.amount>cart.budget?', so an order above it needs one extra confirmation at checkout':'')+
        '; to change it, edit Delivery profile.'
      if (!message) return say('I don’t keep a separate spending limit for a chat.'+saved(false)+' To limit one search, add a price, for example “veg thali under '+rupees(budget.amount)+'”.')
      preface=(preface?preface+' ':'')+'I’ll look up to '+rupees(budget.amount)+' for this request.'+saved(true)
    }
    const notice=allergy?' '+allergyNotice:l.hold?' '+hold:''
    if (preference?.kind==='historyOff') return say('Order history for suggestions is off. I cleared this chat’s recommendation history. Your orders are unchanged.'+
      notice+(state.limits.amount?' '+unitQuestion(state.limits.amount):''))
    if (preference?.kind==='resetTastes') return say('I cleared your likes, dislikes and spice preferences. Your restrictions and order history are unchanged.'+
      notice)
    if (/^reset tastes\b/.test(wording)) {
      clearChoices()
      return say('I kept your tastes. To clear them, send “reset tastes” on its own.'+notice)
    }
    if (legacySwap) return say(swapUnavailable)
    if (previous!==undefined && previous!==snapshot) {
      clearChoices()
      return say('Your cart or profile changed elsewhere. Review the latest cart and repeat your request.'+scope)
    }
    if (stop) {
      state.swap=undefined
      if (prior?.kind==='allergen') return say('Okay, I didn’t add it. Would you like something else?')
      return say('Stopped. I made no changes.')
    }
    // R34: read-only and conversational turns answer directly, whatever restriction is pending, then return to the
    // task (generic interjections, as in Rasa's unexpected-input guidance). None of them suggests or adds food.
    const count=cart.items.reduce((s,i)=>s+i.quantity,0)
    const cartNote=count?' Your cart has '+count+' item'+(count===1?'':'s')+' ('+rupees(cart.total)+').':''
    const waiting=allergy?' Recommendations and ordering are paused because your profile lists an allergy the menu tags can’t check.':
      chatHold?' Ordering is paused in this chat because of a requirement I can’t check against the menu.':
      l.unclear?' Before I suggest food, I still need your answer about “'+l.unclear.words+'”.':''
    const approvalNote=prior?.kind==='place'?' The earlier preview was cancelled; say “checkout” to review it again.':''
    // R64 (D-42): greeting and help replies are short points, then the real cart and one question. A later greeting in
    // the same chat skips the list (help still shows it). All of it is code: no model call writes these replies.
    const cartLine=(count?'Your cart: '+count+' item'+(count===1?'':'s')+', '+rupees(cart.total)+'.':'Your cart is empty.')+
      waiting+approvalNote+(waiting?' What would you like to do?':count?' What would you like to do next?':' What would you like to eat?')
    const helpReply=(hello:boolean)=>{
      state.toldHelp=true
      return say((hello?'Hi! ':'')+helpList(tools.checkout)+'\n'+cartLine)
    }
    const greet=()=>state.toldHelp?say('Hi again! '+cartLine):helpReply(true)
    async function recallOrder(last:boolean) {
      action='track'
      if (!tools.checkout) return say(unavailable)
      const id=state.lastOrder??state.recentOrders.at(-1)
      if (!id) return say(last
        ? (state.useHistory?'I don’t have any orders in your history yet.':'I don’t have an order from this chat, and order history is off, so I can’t recall earlier orders. Say “use order history” to remember future ones.')
        : 'I don’t have a recent order in this chat. Say “use order history” so I can remember your orders, or send “track” with the order reference shown on its tracking card.')
      const order=await read<OrderView>('track_order',{order_id:id})
      if (order.order_id!==id) throw Error()
      return say((last?describeOrder(order):describeStatus(order))+approvalNote)
    }
    // R54: "what's the delivery time": the latest order's live estimate, else the cart's estimate, else a plain answer.
    async function deliveryTime() {
      if (state.lastOrder??state.recentOrders.at(-1)) return await recallOrder(false)
      action='view_cart'
      if (cart.items.length&&nonnegative(raw.eta_minutes)) return say('Nothing is ordered yet. Your cart'+
        (plainName(raw.restaurant_name,'')?' from '+plainName(raw.restaurant_name,''):'')+' would take about '+raw.eta_minutes+
        ' min to deliver (estimate). Say “checkout” to review it.'+approvalNote)
      return say('There’s no order yet, so there’s no delivery time to show. Each dish I suggest shows its estimated delivery time.'+
        approvalNote+' What would you like to eat?')
    }
    // R56 (D-32): how a group order works, from what the app supports (src/domain/group.ts), concisely. One question
    // at most, and only when the next step needs it.
    function groupAnswer() {
      action='reply'
      const split=/\bsplit\b/i.test(wording)?' Splitting the bill isn’t supported: one person places the order.':''
      if (!(opts.groups??tools.checkout)) return say('Group orders aren’t available on this site right now. You can still order for everyone yourself: ask for the dishes and portions, for example “2 veg biryani”.'+split+approvalNote)
      const place=plainName(raw.restaurant_name,'')
      if (cart.items.length) return say('You can start one now: tap Group order in the cart panel and share the invite link that appears. '+
        'Friends sign in, join with their name and add dishes'+(place?' from '+place:'')+'; each friend’s dishes are checked against their own saved diet and allergies, your allergy rules still apply to the whole order, and you see who added what. '+
        'Only you review and place the order, which closes the link; you can also cancel the group order early.'+split+approvalNote)
      return say('Here’s how a group order works: tap Group order in the cart panel and add one dish (the group orders from that restaurant), then share the invite link that appears. '+
        'Friends sign in, join with their name and add dishes, and you see who added what. Only you review and place the order.'+split+approvalNote+
        ' Which dish or restaurant would you like to start with?')
    }
    if (trackWords.test(wording) || lastOrderWords.test(wording)) return await recallOrder(lastOrderWords.test(wording))
    if (greetWords.test(wording)) return greet()
    if (thanksWords.test(wording)) return say('You’re welcome!'+approvalNote+(cart.items.length&&!cart.blocked&&!waiting?' Say “checkout” when you’re ready, or ask for anything else.':' Anything else?'))
    if (helpWords.test(wording)) return helpReply(false)
    const offTopic=outOfScope.test(wording) && !foodWords.test(wording)
    // R35: an AI planner decides what is off topic (layer 1); the keyword list is only the rule-planner route.
    if (offTopic && !conversational) return say(offTopicText+approvalNote+' What would you like to eat?')
    const managingOrder=/^(?:track|cancel)\b/i.test(message) || (yes && prior?.kind==='cancel')
    // R31: removals (in plain phrasing) and viewing the cart stay available during any pause.
    const exitTurn=/^remove\b/i.test(message)||!!canonicalRemoval(message)||viewWords.test(message)
    if (allergy && !managingOrder && !exitTurn) {
      if (preference?.kind==='statement') updateTastes(state.tastes,preference.changes)
      return say(allergyNotice+(l.amount?' '+unitQuestion(l.amount):''))
    }
    if (reviewQuestion.test(message) || (reviewWords.test(message) && (reviewAll!==snapshot || cart.items.length<2)))
      return say('Review the latest cart and ask for checkout first.')
    if (/^make (?:it|that|this) (?:zero|0)[.!?]?$/i.test(message)) {
      clearChoices()
      // R42: point to the cart's − buttons rather than asking for a dish id.
      return say(cart.items.length===1?'To remove '+plainName(cart.items[0].name,'this dish')+', use the − button in the cart.':
        'Which dish should I remove? Use the − button next to it in the cart.')
    }
    if (!resolvedQuery && !resumed && nothingToAvoid(message)) {
      clearChoices()
      return say(l.hold || cart.restrictions.saved.unknown ? hold : foodOnly(message) ?
        'There is no pending dish search. I kept your restrictions and cleared any approval.' : nothingNoted)
    }
    if (((l.hold && !l.foodQuery && !l.unclear) || cart.restrictions.saved.unknown) &&
        !managingOrder && !exitTurn) {
      clearChoices()
      return say(hold)
    }
    if (l.amount && !managingOrder && !exitTurn) {
      clearChoices()
      return say(unitQuestion(l.amount))
    }
    if (previousAmount && !l.amount)
      return say('I updated the limit. Please repeat your request.')
    if (l.foodQuery && !managingOrder && !exitTurn) {
      clearChoices()
      action='clarify'
      return say(foodQuestion)
    }
    if (l.unclear && !managingOrder && !exitTurn) {
      clearChoices()
      action='clarify'
      const asked=l.unclear.asked??0
      l.unclear.asked=asked+1
      return say(unclearQuestion(l.unclear.words,asked))
    }
    const again=reorderWords.exec(wording)
    if (again) return await reorder(again[1],[...again[2].matchAll(/ (\d+) (d\d{4})/g)].map(m=>({dish:m[2].toUpperCase(),quantity:Number(m[1])})))
    // R34: food for a child is a focused question with options; Genie cannot judge what suits a child.
    if (kidWords.test(wording) && !/\d/.test(wording) && !FOODISH.test(wording) && !mildWords.test(wording)) {
      clearChoices()
      action='clarify'
      return say('Happy to help. I can’t judge which dishes suit a child, so tell me what they like or anything to avoid. For example, say “something mild” for low-spice dishes, or “paneer under ₹250”.')
    }
    // R34: "something cheap" with no amount asks for one figure instead of inventing a limit.
    if (cheapWords.test(wording) && !/\d/.test(wording) && l.cap===undefined) {
      clearChoices()
      action='clarify'
      return say('What’s the most you’d like to spend? For example “under ₹200” or “veg thali under ₹250”.')
    }
    const withinTime=(eta:number|null)=>l.etaMinutes===undefined || (nonnegative(eta)&&eta<=l.etaMinutes)
    async function canOrder(){
      if (!cart.items.length || cart.blocked || l.hold || l.amount || !raw.restaurant_id) return false
      if (!withinTime(raw.eta_minutes)) return false
      if (allergy) return false
      if (!l.diets.size) return true
      const dishes=await menu(raw.restaurant_id)
      return cart.items.every(i=>dishes.some(d=>d.id===i.dish_id && allowed(d)))
    }
    // R46 (D-17): "yes" to the allergen-tag question resumes that exact add below; every check runs again.
    let consented:Extract<Approval,{kind:'allergen'}>|undefined
    if (yes && prior?.kind==='allergen') {
      action='approval'
      if (snapshot!==prior.snapshot || now()>=prior.deadline || !tagged)
        return say('That question is no longer valid because your cart or profile changed. Pick the dish again.')
      consented=prior
      replacing=prior.replace
      state.allergyConsent=true
      if (!(state.hinted??[]).includes(prior.dish)) state.hinted=[...(state.hinted??[]),prior.dish].slice(-20)
    }
    if (yes && !consented) {
      action='approval'
      if (!prior || !tools.checkout) return say(expired)
      if (prior.kind==='cancel') {
        touched=true
        const result=await read<{status:string,order_id:string}>('cancel_order',{order_id:prior.order})
        if (result.status!=='CANCELLED'||result.order_id!==prior.order) throw Error()
        state.recentOrders=state.recentOrders.filter(id=>id!==prior.order)
        return say('Order cancelled.')
      }
      if (prior.kind!=='place' || snapshot!==prior.snapshot || !await canOrder() || now()>=prior.deadline) return say(expired)
      touched=true
      const result=await call('place_order',{confirmation_id:prior.confirmation,
        ...(prior.challenge?{challenge_id:prior.challenge}:{})})
      if (result.isError) {
        const {error}=result.data as {error?:{code:string,challenge?:{challenge_id:string,total:number,budget:number,expires_at:string,reasons:string[]}}}
        const challenge=error?.challenge
        if (error?.code!=='RECONFIRMATION_REQUIRED'||!challenge||prior.challenge||
            !validId(challenge.challenge_id)||challenge.total!==cart.total||challenge.budget!==cart.budget||
            !prior.preview.reasons.length||JSON.stringify(challenge.reasons)!==JSON.stringify(prior.preview.reasons))
          return say(error?.code && error.code!=='INTERNAL'?expired:uncertain)
        const deadline=Math.min(prior.deadline,Date.parse(challenge.expires_at))
        if (!Number.isFinite(deadline)||now()>=deadline) return say(expired)
        const preview={...prior.preview,expires:new Date(deadline).toISOString()}
        state.pending={...prior,preview,deadline,challenge:challenge.challenge_id}
        emit({type:'preview',summary:preview,again:true})
        const why=preview.reasons.map(r=>r==='ABOVE_2000'?'₹2,000':'your default budget')
        return say('This exceeds '+why.join(' and ')+'. Confirm '+rupees(cart.total)+' once more. '+ask)
      }
      const order=result.data as {order_id:string,status:string,total:number}
      if (!validId(order.order_id)||order.status!=='PLACED'||order.total!==cart.total) throw Error()
      state.lastOrder=order.order_id
      if (state.useHistory) state.recentOrders=[...state.recentOrders.filter(id=>id!==order.order_id),order.order_id].slice(-5)
      emit({type:'order',order_id:order.order_id})
      return say('Order '+order.order_id+' placed for '+rupees(cart.total)+'.')
    }
    if (prior && !consented) say(prior.kind==='allergen'?'I didn’t add that dish.':'Previous approval cleared.')
    if (!model) return say('Chat is waiting for a model connection.')
    if (preference?.kind==='historyInfo') return say('Order history for suggestions is '+(state.useHistory?'on':'off')+'. Say “use order history” to remember up to five future orders here or “stop using order history” to clear the list.')
    if (preference?.kind==='historyOn') {
      clearChoices()
      if (!tools.checkout) return say(unavailable)
      state.useHistory=true
      return say('I’ll remember up to five new orders for suggestions, including in your later sessions. Say “stop using order history” to clear that list.')
    }
    if (preference?.kind==='negated') {
      clearChoices()
      return say('I kept your existing restrictions. Which diet should I look for?')
    }
    if (preference?.kind==='statement') {
      clearChoices()
      action='preferences'
      updateTastes(state.tastes,preference.changes)
      const t=state.tastes
      if ((t.like==='chicken'||t.also?.includes('chicken'))&&(cart.restrictions.saved.diet!=='nonveg'||l.diets.size)) {
        t.also=t.also?.filter(food=>food!=='chicken')
        if (t.like==='chicken') t.like=t.also?.shift()
        if (!resolvedQuery) return say('I’ll keep your dietary restrictions. Which alternative to chicken would you like?')
      }
      const notes=[
        ...[...l.diets].map(d=>d==='veg'?'vegetarian dishes':d+' dishes'),
        ...(t.like?['names mentioning '+[t.like,...(t.also??[])].join(' or ')]:[]),
        ...(t.spice?[t.spice==='mild'?'lower spice levels':'higher spice levels']:[]),
      ]
      const avoid=t.dislikes.size?' I’ll skip dish names mentioning '+[...t.dislikes].join(' or ')+'.':''
      if (!resolvedQuery) return say((notes.length?'I’ll look for '+notes.join(' and ')+' in this chat.':'Got it.')+avoid+
        ' What would you like to try?')
    }
    // R46: a message that only states an allergy ("I'm allergic to peanuts") is answered here, without a planner call.
    if (statedNote && resolvedQuery===undefined && !FOODISH.test(wording) &&
        !/\b(?:order|show|find|get|want|suggest|recommend|menu|under|below|within|spicy|mild|sweet|cheap|something|anything|hungry|eat something)\b|\d/.test(wording.replace(/\b(?:can'?t|cannot|not able to|unable to) eat\b/g,'')))
      return say('What would you like to eat?')
    let suggesting=preference?.kind==='suggest'
    async function offerUsual(scope:string|undefined) {
      // R34 (G2): "my usual", "my usual from <restaurant>". Built only from opted-in order history, read back through
      // track_order; the dish is offered (never added) and every eligibility and limit check still applies.
      clearChoices()
      action='suggest'
      if (!state.useHistory) return say('Order history is off, so I don’t keep past orders for suggestions. Say “use order history” to remember future orders. What would you like today?')
      if (!tools.checkout) return say(unavailable)
      const found=await usualOrder(state.recentOrders,id=>read<OrderView>('track_order',{order_id:id}),scope)
      const where=scope?(found.restaurantName?' from '+plainName(found.restaurantName,'that restaurant'):''):''
      if (!found.orders) return say('I don’t have any orders in your history yet. What would you like today?')
      if (!found.scoped) return say('I don’t see an order from '+(scope&&/^[a-z0-9' ]{1,40}$/.test(scope)?'“'+scope+'”':'that restaurant')+' in your recent orders. What would you like today?')
      if (found.tied) return say('You’ve ordered '+found.tied.map(d=>plainName(d.name,d.id)+' ('+d.id+')').join(' and ')+
        ' equally often'+where+', so there isn’t one usual. Which would you like?')
      const top=found.top
      if (!top) return say('I don’t see a clear repeat yet'+where+': a usual needs the same dish in at least two of your recent orders.'+
        (found.last?' Your last order'+where+' included '+plainName(found.last.name,found.last.id)+' ('+found.last.id+').':'')+' What would you like today?')
      const name=plainName(top.name,top.id)+' ('+top.id+')'
      let dishes:DishView[]=[]
      try {dishes=await menu(top.restaurant)} catch (e) {if (!(e instanceof Refused)) throw e}
      const available=ranked(dishes.map(d=>({d,r:top.restaurant})))
      const match=available.find(c=>c.id===top.id)
      const often='it was in '+top.count+' orders out of your last '+found.scoped+(scope?' there':'')
      if (match && dishes.filter(d=>d.id===top.id).length===1 && fitsTaste(state.tastes,match,available) &&
          (!raw.restaurant_id||raw.restaurant_id===top.restaurant) && match.price<=(l.cap??Infinity)) {
        state.choices=[match]
        emit({type:'choices',choices:drawn(state.choices)})
        return say('Your usual'+where+' is '+name+', '+rupees(match.price)+': '+often+'. Tap Add, or say “add '+top.id+'”.')
      }
      const why=!dishes.length?'the restaurant isn’t taking orders right now':
        match&&!fitsTaste(state.tastes,match,available)?'it doesn’t match the preference you gave in this chat':
        !match?'it doesn’t fit your current diet, allergen-tag or time limits, or it’s no longer on the menu':
        raw.restaurant_id&&raw.restaurant_id!==top.restaurant?'your cart has items from another restaurant':'it would go over your spending limit'
      return say('Your usual'+where+' is '+name+', but I can’t offer it right now: '+why+'. Ask for the menu or name a dish to see alternatives.')
    }
    /**
     * R65 (D-43): Reorder from Orders. The server reads the order (this account's own: NOT_FOUND otherwise), checks
     * that the lines asked for are in it, and reads today's menu. Only dishes that pass today's checks are added: diet,
     * allergen tags, delivery time, a per-message price limit, on the menu and open. With a recognised allergy nothing
     * is added in one step: the dishes are shown with Add, so each add asks about the menu-tag limit as usual (D-17).
     * The cart must be empty, so a reorder never mixes with another cart. Nothing is ever placed here.
     */
    async function reorder(orderId:string,wanted:{dish:string,quantity:number}[]) {
      clearChoices()
      action='reorder'
      if (!tools.checkout) return say(unavailable)
      if (cart.items.length) return say('Your cart already has items, so I didn’t add anything from that order. Check out or remove them first, then tap Reorder again.')
      const lookup=await call('track_order',{order_id:orderId})
      if (lookup.isError && (lookup.data as {error?:{code?:unknown}}|null)?.error?.code==='NOT_FOUND')
        return say('I can’t find that order on your account, so I didn’t change your cart.')
      if (lookup.isError || !lookup.data || typeof lookup.data!=='object') throw new Refused()
      const order=lookup.data as OrderView
      if (order.order_id!==orderId || !Array.isArray(order.items)) throw Error()
      const inOrder=(w:{dish:string,quantity:number})=>order.items.some(i=>i.dish_id===w.dish&&w.quantity<=i.quantity)
      if (new Set(wanted.map(w=>w.dish)).size!==wanted.length || !wanted.every(inOrder))
        return say('Those dishes aren’t all in that order, so I didn’t change your cart.')
      const place=plainName(order.restaurant_name,'that restaurant')
      const named=(w:{dish:string,quantity:number})=>w.quantity+' × '+plainName(order.items.find(i=>i.dish_id===w.dish)?.name,w.dish)
      let dishes:DishView[]=[]
      try {dishes=await menu(order.restaurant_id)} catch (e) {if (!(e instanceof Refused)) throw e}
      if (!dishes.length) return say(place+' isn’t taking orders right now, so I didn’t add anything. Try again later, or ask me for another restaurant.')
      const eligibleNow=ranked(dishes.map(d=>({d,r:order.restaurant_id})))
      const can=wanted.filter(w=>dishes.filter(d=>d.id===w.dish).length===1&&eligibleNow.some(c=>c.id===w.dish))
      const skipped=wanted.filter(w=>!can.includes(w))
      const why=' doesn’t fit your current diet, allergen-tag or time limits, or is no longer on the menu'
      const notAdded=skipped.length?' Not added: '+skipped.map(named).join(', ')+(skipped.length===1?' (it'+why+').':' (each'+why+').'):''
      if (!can.length) return say('I couldn’t add anything from your '+place+' order.'+notAdded+' Ask for the menu to choose something else.')
      if (tagged) {
        state.choices=eligibleNow.filter(c=>can.some(w=>w.dish===c.id))
        emit({type:'choices',choices:drawn(state.choices)})
        return say('Your profile lists an allergy, so I won’t add these in one step. Here are the dishes from your '+place+
          ' order you can order today: tap Add on each, and I’ll ask about the menu-tag limit first.'+notAdded)
      }
      touched=true
      let version=cart.version
      for (const w of can) {
        const result=await call('add_to_cart',{dish_id:w.dish,quantity:w.quantity,mode:'add',expected_version:version})
        if (result.isError && (result.data as {error?:{code?:unknown}}|null)?.error?.code==='CART_CONFLICT') {
          modelTurn=false
          return say('Your cart changed while I was adding your order. Review the latest cart before trying again.')
        }
        if (result.isError || !result.data || typeof result.data!=='object') throw new Refused()
        version++
      }
      const price=new Map(dishes.map(d=>[d.id,d.price]))
      // Verified from the server cart afterwards (the finally block): exactly these lines, at today's prices.
      verifyEdit=(updated,restaurant)=>updated.version===version&&restaurant===order.restaurant_id&&updated.items.length===can.length&&
        updated.items.every(i=>can.some(w=>w.dish===i.dish_id&&w.quantity===i.quantity)&&i.unit_price===price.get(i.dish_id))
      describeEdit=updated=>'Added your '+place+' order again: '+can.map(named).join(', ')+'. Your cart total is now '+rupees(updated.total)+
        ' at today’s prices.'+notAdded+' Say “checkout” when you’re ready to review the order.'
    }
    if (preference?.kind==='usual') return await offerUsual(preference.restaurant)
    if (suggesting) {
      clearChoices()
      action='suggest'
      const t=state.tastes
      if (state.useHistory && !t.like&&!t.spice&&state.recentOrders.length>=2) {
        const top=tools.checkout&&state.recentOrders.length>=2?
          await frequent(state.recentOrders,id=>read<OrderView>('track_order',{order_id:id})):undefined
        if (top) {
          const dishes=await menu(top.restaurant)
          const available=ranked(dishes.map(d=>({d,r:top.restaurant})))
          const match=available.find(c=>c.id===top.id)
          if (match && dishes.filter(d=>d.id===top.id).length===1 && fitsTaste(t,match,available) &&
              (!raw.restaurant_id||raw.restaurant_id===top.restaurant) && match.price<=(l.cap??Infinity)) {
            choices(dishes.filter(d=>d.id===top.id).map(d=>({d,r:top.restaurant})))
            return say('Looking at your last '+state.recentOrders.length+' orders, '+top.id+' appeared most often ('+top.count+' orders). To choose it, reply “add '+top.id+'”.')
          }
        }
      }
    }
    if (!l.hold && !cart.restrictions.saved.unknown && !forced) {
      const conflict=requestedConflict(message,cart)
      if (conflict && !exitTurn) {
        clearChoices()
        // R54 (D-29): the diet guardrail is unchanged; the reply now says which diet blocks the request and what the user
        // can do. A saved diet is changed only by the user on the profile page, never from chat; a diet stated only in
        // this chat is cleared by a new chat.
        if (conflict==='diet') {
          const r=cart.restrictions
          const fromProfile=requestedConflict(message,{...cart,restrictions:{...r,chat:{...r.chat,diets:[],allergens:[]}}})==='diet'
          if (fromProfile) return say('Your saved profile is set to '+DIET_WORD[r.saved.diet]+', so I can’t add that dish. If you’d like it, '+
            'change your diet yourself in Delivery profile (Edit profile); I can’t change it from chat. Or I can find a '+
            DIET_WORD[r.saved.diet]+' option instead: which dish or cuisine would you like?')
          const chatDiet=r.chat.diets.find(d=>d!=='nonveg')
          return say('Earlier in this chat you asked for '+(chatDiet?DIET_WORD[chatDiet]:'restricted')+' food, so I’m leaving that dish out for this chat. '+
            'Say “start new chat” to clear it, or ask for a '+(chatDiet?DIET_WORD[chatDiet]:'different')+' option instead.')
        }
        return say('That request conflicts with your '+conflict+' restriction. Which alternative would you like to look for?')
      }
      if (!conversational && /^(?:something|anything)(?: nice| good)?[.!?]?$/i.test(message)) {
        clearChoices()
        // R34: escalate (open question, then examples, then exits) instead of repeating one question.
        return notUnderstood(true)
      }
    }
    const comparison=compareShown(message,state.choices)
    function describeChoice() {
      const c=comparison?.winner
      if (!c || !comparison) return clarify('dish')
      const detail=comparison.metric==='price'?'costs '+rupees(c.price):comparison.metric==='eta'?
        'has an estimated delivery time of '+c.eta+' min':'has a spice level of '+c.spice+'/5'
      return say('Among the options shown, '+c.id+' '+detail+'. To select it, reply “add '+c.id+'”.')
    }
    if (comparison?.question) return describeChoice()
    if (comparison && !comparison.winner) return clarify('dish')
    // Only the exact requested numeric correction on the next turn can bypass
    // another model guess. All cart, item, restriction and budget checks still run.
    const corrected=correction && message.toLowerCase().replace(/[.!]$/,'')==='make it '+correction.quantity &&
      cart.items.length===1 && cart.items[0].dish_id===correction.id ? correction : undefined
    const paused=l.hold || !!l.amount || allergy
    // R34: "something mild" (or "milder" with an empty cart) browses with the lowest menu spice levels first.
    const mildBrowse=!cart.items.length&&mildWords.test(wording)
    // R31: exact one-click commands from the UI. They only pick the dish and count; every check below still runs.
    const direct=/^add 1 (D\d{4})$/i.exec(message)
    const step=/^set (D\d{4}) to ([1-9]|[1-4]\d|50)$/i.exec(message)
    const swapAnswer=swapAsked&&!paused?namedLine(message,cart.items.map(i=>({id:i.dish_id,name:i.name}))):undefined
    const moreRequest=!paused&&moreWords.test(wording)?state.more:undefined
    const shownBefore=moreRequest?state.choices:[]
    const local:Proposal|undefined=paused?heldCommand(message):
      consented?{tool:'add_to_cart',mode:consented.mode,quantity:consented.quantity,dish_id:consented.dish}:
      moreRequest?{tool:'search_restaurants',args:{...moreRequest.args}}:
      swapAnswer?{tool:'swap_milder',dish_id:swapAnswer}:
      direct&&state.choices.some(c=>c.id===direct[1].toUpperCase())?{tool:'add_to_cart',mode:'add',quantity:1,dish_id:direct[1].toUpperCase()}:
      step&&cart.items.some(i=>i.dish_id===step[1].toUpperCase())?{tool:'add_to_cart',mode:'set',quantity:Number(step[2]),dish_id:step[1].toUpperCase()}:
      corrected?{tool:'add_to_cart',mode:'set',quantity:corrected.quantity,dish_id:corrected.id}:
      reviewWords.test(message)?{tool:'preview_order'}:
      // R59: the group cart's "Browse menu" button; the restaurant comes from the active group below, never from a guess.
      groupMenuWords.test(wording)?{tool:'clarify',slot:'restaurant'}:
      // R35: exact commands need no planner call (they are what any planner proposes for them). Each still goes
      // through selection, quantity, menu, limit and consent checks below.
      // The rule planner keeps its R34 path (it is free, and its tests exercise proposal validation on these words).
      conversational&&viewWords.test(message)?{tool:'view_cart'}:
      conversational&&checkoutWords.test(message)?{tool:'preview_order'}:
      conversational&&state.choices.length&&ordinalPick.test(wording)?{tool:'add_to_cart',mode:'add',quantity:1}:
      conversational&&quantityFor&&/^(?:[1-9]|[1-4]\d|50)$/.test(wording)?{tool:'add_to_cart',mode:'add',quantity:Number(wording)}:
      suggesting?{tool:'search_restaurants',args:state.tastes.like&&!state.tastes.also?.length?{query:state.tastes.like}:
        state.tastes.like||state.tastes.spice?{}:{cuisine:mealFor(now(),wording,weather).cuisine}}:
      mildBrowse||(cheapWords.test(wording)&&!/\d/.test(wording))?{tool:'search_restaurants',args:{}}:
      forced?{tool:'search_restaurants',args:{query:forced}}:undefined
    if (paused && !local) return say(hold.includes('start new chat')?hold:hold+' You can say “remove the paneer one”, “show my cart”, “track my order” or “start new chat”.')
    // R34: a time-of-day cuisine is only a starting point (fallback below and in the reply).
    let timed=suggesting&&local?.tool==='search_restaurants'&&local.args.cuisine!==undefined
    let spiceOrder:'mild'|'spicy'|undefined
    // R35: names and limits let an AI planner resolve "swap the dosa" or "something under my budget"; no diet,
    // allergen, address or account data is sent (contract.ts).
    // The rule planner gets ids only, as before (it has no use for names).
    const planning:ModelInput={
      message:resumed??message,history:structuredClone(state.history),
      cart:cart.items.map(i=>({id:i.dish_id,...(conversational?{name:i.name}:{}),quantity:i.quantity,price:i.unit_price})),
      choices:state.choices.map(({id,name,restaurant,price,spice})=>({id,...(conversational?{name}:{}),restaurant,price,spice})),
      ...(conversational?{profile:{budget:cart.budget,cap:l.cap??null,etaMinutes:l.etaMinutes??null,meal:mealFor(now()).meal}}:{}),
    }
    let p=local??await model.decide(planning,signal).catch(async (e:unknown)=>{
      if (signal.aborted) throw e
      if (checkoutWords.test(message)) return {tool:'preview_order'} as Proposal
      // R35 (fallback): the AI planner failed (timeout, rate limit, provider error), so the rule planner handles this
      // message with the R34 routes it would have taken.
      const fallback=model.fallback
      if (!fallback) throw e
      if (offTopic) return {tool:'reply',intent:'out_of_scope'} as Proposal
      if (resolvedQuery!==undefined) {
        forced=resolvedQuery
        return {tool:'search_restaurants',args:{query:resolvedQuery}} as Proposal
      }
      return fallback.decide(planning,signal)
    })
    signal.throwIfAborted()
    if (!p || typeof p!=='object') return notUnderstood()
    modelTurn=!local
    // R35 hybrid chips: the AI's follow-up picks travel beside the action and never change it.
    if ('next' in p) {
      const {next:picks,...action}=p
      if (modelTurn&&conversational&&model.aiChips&&Array.isArray(picks)) aiNext=picks
      p=action as Proposal
    }
    // R35: code owns limits. An AI planner copied the saved budget into max_price in the first free-tier run (a
    // per-dish limit nobody asked for), so its price, time and city fields are dropped: the limits parsed from the
    // user's own words (l.cap, l.etaMinutes) and the profile city still apply below. A rating needs a stated number,
    // and a cuisine the query already names is redundant (it emptied searches in cities without that cuisine).
    if (modelTurn&&conversational&&p.tool==='search_restaurants') {
      const args={...p.args}
      delete args.max_price
      delete args.max_eta_minutes
      delete args.city
      if (!/\d/.test(message)) delete args.min_rating
      if (args.cuisine&&args.query?.toLowerCase().includes(args.cuisine.toLowerCase())) delete args.cuisine
      p={tool:'search_restaurants',args}
    }
    if (swapRequest && p.tool!=='swap_milder' && !mildBrowse) {
      if (!cart.items.length) return say('Your cart is empty, so there’s nothing to swap yet. What would you like to eat?')
      // The planner only sees dish ids; a unique cart line named in the message ("swap the dosa…") still counts.
      const named=/\?\s*$/.test(message)?undefined:namedLine(message,cart.items.map(i=>({id:i.dish_id,name:i.name})))
      if (named) p={tool:'swap_milder',dish_id:named}
    }
    if (swapRequest && p.tool!=='swap_milder' && !mildBrowse) {
      state.swapAsk=true
      return say('Which dish should I swap for something milder: '+cart.items.map(i=>plainName(i.name,i.dish_id)).join(' or ')+'?')
    }
    if (comparison) {
      if (p.tool==='clarify'||p.tool==='view_cart') return describeChoice()
      if (p.tool!=='add_to_cart'||p.mode!=='add'||
          (p.dish_id!==undefined && p.dish_id!==comparison.winner?.id)) return clarify('dish')
    }
    const removal=p.tool==='add_to_cart' && p.mode==='set' && p.quantity===0
    if (!removal && paused && p.tool!=='view_cart' &&
        p.tool!=='track_order' && p.tool!=='request_cancel') return say(hold)
    // R54 (D-27): code checks the planner's verdict. A delivery-time question is about the order, never off topic, and
    // "I didn't catch that" does not answer it.
    if (((p.tool==='reply'&&p.intent==='out_of_scope')||p.tool==='clarify')&&deliveryQuestion.test(wording)&&!comparison&&!swapRequest)
      return await deliveryTime()
    // An AI track_order for a delivery-time question with no order: the cart's estimate. "track none" still asks for an id.
    if (p.tool==='track_order'&&p.order_id===undefined&&!state.lastOrder&&deliveryQuestion.test(wording)) return await deliveryTime()
    // R56 (D-32): the AI decides first; a group-order question it answers without a concrete action (help, chat, an open
    // suggestion, "didn't catch that") gets the app's fixed explanation. A named dish or cuisine still searches.
    if (groupQuestion.test(wording)&&!comparison&&!swapRequest&&(p.tool==='reply'||p.tool==='clarify'||
        (p.tool==='suggest'&&!p.query&&!p.cuisine)||(p.tool==='search_restaurants'&&!p.args.query&&!p.args.cuisine))) return groupAnswer()
    // R59: during a group order a menu request shows the group's restaurant, read from the server, so it still works
    // after a refresh (when no restaurant was chosen in this chat). A named dish or cuisine still searches; a specific
    // restaurant the planner resolved is kept. If the group can't be read, or the cart is from another restaurant, say
    // so rather than guess. Adding from the menu is the ordinary add (the host's rules), into the shared cart.
    const groupMenu=groupMenuWords.test(wording)
    let groupFrom=false
    if (opts.activeGroup&&!comparison&&!swapRequest&&(groupMenu||(menuWords.test(wording)&&(p.tool==='clarify'||p.tool==='reply'||
        (p.tool==='suggest'&&!p.query&&!p.cuisine)||(p.tool==='search_restaurants'&&!p.args.query&&!p.args.cuisine)||
        (p.tool==='get_menu'&&!restaurantId(p.restaurant_id)))))) {
      let active:{restaurantId:string}|null
      try {active=await opts.activeGroup()} catch {signal.throwIfAborted();return say(groupLost)}
      if (active) {
        if (!restaurantId(active.restaurantId)||(raw.restaurant_id&&raw.restaurant_id!==active.restaurantId)) return say(groupLost)
        p={tool:'get_menu',restaurant_id:active.restaurantId}
        groupFrom=true
      } else if (groupMenu) return say('You don’t have an active group order, so there’s no group menu to open. Ask for a dish, a cuisine or a restaurant instead.')
    }
    if (p.tool==='reply') {
      // R35: talk without acting. Help and off-topic replies are always templates; small talk may use the planner's
      // own sentence if it passes checkedReply. Cart and approval notes are always added by code.
      action='reply'
      const own=p.intent==='greeting'||p.intent==='thanks'||p.intent==='chat'?checkedReply(p.text):undefined
      if (p.intent==='help') return helpReply(false)
      if (p.intent==='out_of_scope') return say(offTopicText+approvalNote+' What would you like to eat?')
      if (p.intent==='thanks') return say((own??'You’re welcome!')+approvalNote+(cart.items.length&&!cart.blocked&&!waiting?' Say “checkout” when you’re ready, or ask for anything else.':own?'':' Anything else?'))
      if (p.intent==='greeting'&&!own) return greet()
      return say((own??'I’m here to help with food.')+cartNote+waiting+approvalNote+
        (own?'':' Tell me a dish, a cuisine or a budget, or say “surprise me”.'))
    }
    if (p.tool==='last_order') return await recallOrder(true)
    if (p.tool==='usual') return await offerUsual(p.restaurant)
    if (p.tool==='suggest') {
      // R35: an open suggestion runs as a search. With no cuisine or dish named, it starts from the India-time meal.
      suggesting=true
      spiceOrder=p.spice
      const args:SearchRestaurantsInput={}
      if (p.query) args.query=p.query
      if (p.cuisine) args.cuisine=p.cuisine
      // A spice wish alone browses every cuisine, ordered by menu spice level.
      if (!p.query&&!p.cuisine&&!p.spice) {
        args.cuisine=mealFor(now(),wording,weather).cuisine
        timed=true
      }
      p={tool:'search_restaurants',args}
    }
    if (p.tool==='clarify') {
      if (p.slot==='quantity'&&/^add /i.test(message)) {
        state.quantityFor=literalSelection(message,state.choices,{tool:'add_to_cart',mode:'add',quantity:1})
      }
      if (!Object.hasOwn(questions,p.slot)||p.slot==='request') return notUnderstood()
      return clarify(p.slot)
    }
    // R47: a quantity edit ("make it two") with nothing in the cart gets one clarifying question, whichever planner
    // proposed what (Gemini proposed view_cart in 5 of 40 intents and the reply asked nothing).
    if (!cart.items.length&&(p.tool==='view_cart'||(p.tool==='add_to_cart'&&p.mode==='set'))&&editWords.test(message))
      return say('Your cart is empty, so there’s nothing to change yet. Which dish would you like, and how many?')
    if (p.tool==='view_cart') return say(cart.items.length?'Your cart totals '+rupees(cart.total)+'.':'Your cart is empty.')
    if (p.tool==='track_order'||p.tool==='request_cancel') {
      if (!tools.checkout) return say(unavailable)
      const order=p.order_id??state.lastOrder
      if (!validId(order) || (order!==state.lastOrder&&!message.includes(order))) return say('What is your order ID?')
      // R34: an id that this account does not own (or that does not exist) is a plain lookup miss, not a refusal of
      // the cart. The server answers NOT_FOUND for both, so the reply never reveals whether another user's order exists.
      const lookup=await call('track_order',{order_id:order})
      if (lookup.isError && (lookup.data as {error?:{code?:unknown}}|null)?.error?.code==='NOT_FOUND')
        return say('I can’t find order '+order+' on your account. Check the ID in your confirmation, or say “where is my order?” for your latest one.')
      if (lookup.isError || !lookup.data || typeof lookup.data!=='object') throw new Refused()
      const tracked=lookup.data as OrderView
      if (tracked.order_id!==order) throw Error()
      if (p.tool==='track_order') return say(describeStatus(tracked))
      if (!tracked.cancellable) return say(describeStatus(tracked)+' It can no longer be cancelled.')
      state.pending={kind:'cancel',order}
      return say('Cancel order '+order+'? Reply yes or no.')
    }
    if (p.tool==='preview_order') {
      if (!tools.checkout) return say(unavailable)
      if (/^(?:please,? )?(?:make|swap|remove|add|replace)\b/i.test(message)) return clarify('request')
      if (p.max_total!==undefined) {
        if (!nonnegative(p.max_total)) return clarify('request')
        if (l.etaMinutes!==undefined && p.max_total<(l.cap??Infinity))
          return say('I have a delivery time limit. Please give any spending limit in rupees.')
        // R57 (D-31): a limit stated with this checkout ("checkout if it’s under ₹500") holds for this preview only.
        l.cap=Math.min(l.cap??Infinity,p.max_total)
      }
      if (!cart.items.length) return say('Your cart is empty.')
      if (cart.total>(l.cap??Infinity)) return say('Your cart total ('+rupees(cart.total)+') is above '+(l.cap!>=0?'the '+rupees(l.cap!)+' you mentioned':'the limit you mentioned')+
        ', so I haven’t prepared a review. Remove an item, or say “checkout” to review it at its current total.')
      if (!withinTime(raw.eta_minutes)) return say('I can’t confirm delivery within your time limit. Please choose a faster option.')
      if (!await canOrder()) return say(hold)
      // Preexisting partial carts are indistinguishable from deliberate multi-line carts.
      // Require a fresh choice derived from server state.
      // This authorizes only a preview. Placement still requires its own explicit yes.
      if (cart.items.length>1 && !reviewWords.test(message) && !(opts.reviewPage && message==='checkout')) {
        clearChoices()
        state.reviewAll=snapshot
        // R42: names, not dish ids (group orders make multi-item carts common). Catalogue names are checked by plainName.
        const list=cart.items.map(i=>i.quantity+' × '+plainName(i.name,'one item')).join(', ')
        return say('Your cart contains '+list+' for '+rupees(cart.total)+'. To keep every item, reply “preview all items”. '+
          'To drop something first, use the − buttons in the cart.')
      }
      const preview=await read<{confirmation_id:string,expires_at:string,items:Cart['items'],total:number,
        restaurant_id:string,budget:number,delivery_address:{label:string},eta_minutes:number,
        max_total:number|null,above_2000:boolean,over_budget:boolean,reconfirmation_reasons:string[],
        restaurant_name?:unknown,closes_soon?:{closes_at?:unknown,minutes_left?:unknown}}>('preview_order',l.cap===undefined?{}:{max_total:l.cap})
      const deadline=Date.parse(preview.expires_at)
      const reasons=[...(cart.total>2000?['ABOVE_2000']:[]),...(cart.total>cart.budget?['OVER_BUDGET']:[])]
      if (!validId(preview.confirmation_id)||!Number.isFinite(deadline)||now()>=deadline||
          preview.total!==cart.total||preview.restaurant_id!==raw.restaurant_id||preview.budget!==cart.budget||
          preview.above_2000!==(cart.total>2000)||preview.over_budget!==(cart.total>cart.budget)||
          preview.max_total!==(l.cap??null)||!nonnegative(preview.eta_minutes)||!withinTime(preview.eta_minutes)||
          !preview.delivery_address?.label||preview.delivery_address.label!==raw.delivery_address?.label||
          JSON.stringify(lines(preview.items))!==JSON.stringify(cart.items)||
          JSON.stringify(preview.reconfirmation_reasons)!==JSON.stringify(reasons)) return say(expired)
      // R37: the server's closing heads-up, shown only if it is well formed and the restaurant name is a plain name.
      const soon=preview.closes_soon
      const closing=soon&&typeof soon.closes_at==='string'&&/^\d{2}:\d{2}$/.test(soon.closes_at)&&
        Number.isSafeInteger(soon.minutes_left)&&(soon.minutes_left as number)>=1&&(soon.minutes_left as number)<=60&&
        typeof preview.restaurant_name==='string'&&/^[\p{L}\p{N} &'(),.-]{1,60}$/u.test(preview.restaurant_name)?
        {restaurant:preview.restaurant_name,at:soon.closes_at,minutes:soon.minutes_left as number}:undefined
      // R59: the review page names the restaurant, when the server's name is a plain name.
      const restaurant=typeof preview.restaurant_name==='string'&&/^[\p{L}\p{N} &'(),.-]{1,60}$/u.test(preview.restaurant_name)?preview.restaurant_name:undefined
      const summary={items:cart.items,total:cart.total,eta:preview.eta_minutes,address:preview.delivery_address.label,
        expires:preview.expires_at,reasons,...(restaurant?{restaurant}:{}),...(closing?{closing}:{})}
      state.pending={kind:'place',confirmation:preview.confirmation_id,snapshot,preview:summary,deadline}
      action='preview'
      emit({type:'preview',summary,again:false})
      // R37: one plain sentence, matching the card's note ("only" at ten minutes or less; owner asked for no alarm words).
      const heads=!closing?'':closing.restaurant+' closes at '+closing.at+', '+(closing.minutes<=10?'only ':'')+closing.minutes
        +(closing.minutes===1?' minute':' minutes')+' left. '
      return say(heads+ask+tagLimit)
    }
    if (p.tool==='search_restaurants'||p.tool==='get_menu') {
      clearChoices()
      mildFirst=mildBrowse||spiceOrder==='mild'
      spicyFirst=spiceOrder==='spicy'
      cheapFirst=!mildFirst&&!spicyFirst&&cheapWords.test(wording)
      if (moreRequest) {
        mildFirst=moreRequest.order==='mild'
        spicyFirst=moreRequest.order==='spicy'
        cheapFirst=moreRequest.order==='cheap'
        suggesting=moreRequest.suggesting
      }
      state.listedQuantity=discoveryQuantity(message)
      // R34: the restaurants behind the options, so the reply can name them (plain catalogue names only).
      const seen=new Map<string,{name:string,rating:number,cuisine:string}>()
      let filters:{cuisine?:string,min_rating?:number}={}
      // R35 layer 3: with a writer configured, phrase the reply from the shown options' facts. The template is the
      // fallback; the limits line and any allergen-tag notice are always appended by code.
      const written=async (template:string,meal?:string,note?:string)=>{
        const writer=model?.writer
        const options=state.choices.slice(0,5).map(c=>{
          const r=seen.get(c.restaurant)
          // A restaurant whose name is not plain text is left unnamed (its id is never given to the writer).
          return {name:plainName(c.name,''),restaurant:r&&r.name!==c.restaurant?r.name:'',price:c.price,
            rating:r&&Number.isFinite(r.rating)?r.rating:null,spice:c.spice,eta:c.eta}
        }).filter(o=>o.name)
        if (!writer||!options.length) return say(template)
        const facts:WriterInput={message:message.slice(0,500),...(meal?{meal}:{}),cap:l.cap??null,options}
        let text:string
        try {text=await writer.write(facts,AbortSignal.any([signal,AbortSignal.timeout(6000)]))}
        catch {
          signal.throwIfAborted()
          return say(template)
        }
        const ok=checkedWriting(text,facts)
        if (!ok) return say(template)
        // Code, not the writer, states what was searched and which limits the options meet.
        const n=state.choices.length
        const diet=l.diets.has('jain')||cart.restrictions.saved.diet==='jain'?'Jain ':l.diets.has('veg')||cart.restrictions.saved.diet==='veg'?'vegetarian ':
          l.diets.has('eggetarian')||cart.restrictions.saved.diet==='eggetarian'?'eggetarian ':''
        return say(ok+' '+(note?note+' ':'')+'Showing '+(n===1?'1 '+diet+'option':n+' '+diet+'options')+(l.cap!==undefined?' up to '+rupees(l.cap):'')+
          (l.etaMinutes!==undefined?' estimated to arrive within '+l.etaMinutes+' min':'')+'.'+tagLimit)
      }
      if (p.tool==='search_restaurants') {
        const args={...p.args}
        if (!moreRequest&&typeof args.query==='string'&&sweetCategory.test(args.query.trim())) {
          delete args.query
          args.cuisine='Desserts'
        }
        // R34: a meal-time suggestion for a vegetarian, Jain or eggetarian diet asks only for vegetarian dishes.
        if (timed&&(cart.restrictions.saved.diet!=='nonveg'||l.diets.size)) args.veg_only=true
        filters={cuisine:args.cuisine,min_rating:args.min_rating}
        queryWords=typeof args.query==='string'?args.query.toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>2):[]
        if (l.cap!==undefined) args.max_price=Math.min(args.max_price??Infinity,l.cap)
        if (l.etaMinutes!==undefined) args.max_eta_minutes=Math.min(args.max_eta_minutes??Infinity,l.etaMinutes)
        let searched:SearchRestaurantsInput=args
        const search=(a:SearchRestaurantsInput)=>{searched=a;return read<SearchRestaurantsOutput>(p.tool,a as Record<string,unknown>)}
        const hide=new Set(moreRequest?.shown??[])
        // R39: the server matches query words against dish name, restaurant name and cuisine together, so "biryani"
        // in Bengaluru (no biryani anywhere) used to list Rasmalai from the dessert shop "Biryani Express 31". A dish
        // is dropped when a query word appears in its restaurant's name but not in the dish name or cuisine, unless
        // the query names that restaurant (two of its name words, such as "biryani express", or its number, "31").
        const byDish=(d:{name:string},r:{name:string,cuisine?:string},query:unknown=searched.query)=>{
          const words=typeof query==='string'?query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean):[]
          const name=String(r.name).toLowerCase(), hay=(d.name+' '+(r.cuisine??'')).toLowerCase()
          const onlyInName=words.filter(w=>name.includes(w)&&!hay.includes(w))
          if (!onlyInName.length) return true
          const named=name.split(/[^a-z0-9]+/).filter(w=>w&&words.includes(w))
          return named.length>=2||named.some(w=>/^\d+$/.test(w))
        }
        const show=(data:SearchRestaurantsOutput)=>{
          const open=data.restaurants.filter(r=>r.is_open&&(!suggesting||!raw.restaurant_id||r.id===raw.restaurant_id))
          seen.clear()
          for (const r of open) seen.set(r.id,{name:plainName(r.name,r.id),rating:r.rating,cuisine:plainName(r.cuisine,'')})
          const eligible=choices(open.flatMap(r=>r.top_dishes.filter(d=>!hide.has(d.id)&&byDish(d,r)&&(!suggesting||cart.total+d.price<=(l.cap??Infinity))).map(d=>({d,r:r.id}))))
          state.more=state.choices.length?{args:searched,shown:[...hide,...state.choices.map(c=>c.id)],left:eligible-state.choices.length,
            ...(mildFirst?{order:'mild' as const}:spicyFirst?{order:'spicy' as const}:cheapFirst?{order:'cheap' as const}:{}),suggesting}:undefined
        }
        show(await search(args))
        if (moreRequest) {
          action=p.tool
          const n=state.choices.length
          if (n) return say('Here '+(n===1?'is 1 more option':'are '+n+' more options')+' from the same search.'+tagLimit+' Which one would you like?')
          // Nothing new: keep the options already on screen (their Add buttons stay valid).
          state.choices=shownBefore
          state.more={...moreRequest,left:0}
          return say('That’s everything I found for that search. Try a different dish or cuisine, or say “surprise me”.')
        }
        // R34: a time-of-day cuisine is only a starting point; if nothing fits, fall back to every cuisine.
        let fellBack=false
        if (timed&&!state.choices.length) {
          const all={...args}
          delete all.cuisine
          show(await search(all))
          filters={}
          fellBack=true
        }
        // R53 (D-26): a dessert request that found no dessert says so plainly, whatever is shown next. One extra look
        // drops only the price cap (diet, allergen tags and delivery time stay). A dessert above the cap is named, never
        // put in the options, so no Add, "add the first one" or "yes" can order it; only the user's own later request
        // with a higher price ("desserts up to ₹X", a new search) shows it.
        const wantsDessert=!timed&&(args.cuisine==='Desserts'||dessertWords.test(message))
        const dessertNote=async()=>{
          const cap=args.max_price??l.cap
          const wide:SearchRestaurantsInput={...args,cuisine:'Desserts'}
          delete wide.query
          delete wide.max_price
          const over=(await search(wide)).restaurants.filter(r=>r.is_open).flatMap(r=>r.top_dishes
            .filter(d=>allowed(d)&&onTime(d)&&plainName(d.name,'')).map(d=>({d,r})))
            .sort((a,b)=>a.d.price-b.d.price)[0]
          const kept=[...(cart.restrictions.saved.diet!=='nonveg'||l.diets.size?['diet']:[]),...(tagged?['allergen tags']:[]),
            ...(l.etaMinutes!==undefined||args.max_eta_minutes!==undefined?['delivery time']:[])]
          const limits=kept.length?kept.length>1?kept.slice(0,-1).join(', ')+' and '+kept.at(-1):kept[0]:''
          if (over&&cap!==undefined) return {cap,higher:true,fact:'No dessert fits your limit of '+rupees(cap)+'. The lowest-priced one I found that fits your '+
            (limits||'other limits')+' is '+plainName(over.d.name,'')+' at '+rupees(over.d.price)+(plainName(over.r.name,'')?' from '+plainName(over.r.name,''):'')+'.',
            ask:' Would you like to consider a higher price? If so, say “desserts up to '+rupees(over.d.price)+'”.'}
          return {cap,higher:false,fact:'There’s no dessert on any open menu near you'+(limits?' that fits your '+limits:'')+', at any price',ask:''}
        }
        // Savoury options that keep every limit may follow the note; they are labelled as not desserts.
        const besides=async()=>{
          const n=await dessertNote()
          return n.fact+(n.higher?n.ask+' Meanwhile, here are':'. Here are')+' other dishes'+(n.cap!==undefined?' up to '+rupees(n.cap):'')+
            ' that fit your limits instead. They aren’t desserts, and nothing is added until you pick one.'+tagLimit+' Would you like one of these?'
        }
        // R35: an open AI suggestion ("something light") that matched nothing is retried once with only the hard
        // limits (price, time, diet and allergen tags are kept by the server and by allowed()).
        let widened=false
        if (suggesting&&!timed&&!state.choices.length&&(args.query!==undefined||args.cuisine!==undefined||args.min_spice!==undefined)) {
          const open={...args}
          delete open.query
          delete open.cuisine
          delete open.min_spice
          show(await search(open))
          filters={}
          widened=state.choices.length>0
        }
        if (widened) {
          action=p.tool
          if (wantsDessert) return say(await besides())
          return await written('I couldn’t find exactly that, so here are other options'+(l.cap!==undefined?' up to '+rupees(l.cap):'')+
            ' that fit your limits.'+tagLimit+' Would you like one of these, or should I look for a particular dish?',undefined,'I couldn’t find an exact match, so these are other options.')
        }
        if (timed&&fellBack&&state.choices.length) {
          action=p.tool
          const t=mealFor(now(),wording,weather)
          return await written('I looked for '+t.cuisine+' dishes for '+t.meal+(t.because?' because '+t.because:'')+' but none fit your limits right now, so here are other options'+
            (l.cap!==undefined?' up to '+rupees(l.cap):'')+'.'+tagLimit+' Would you like one of these, or is there a dish or cuisine you’d prefer?',t.meal,
            'Nothing from '+t.cuisine+' for '+t.meal+' fit your limits, so these are other options.')
        }
        if (timed&&state.choices.length&&filters.cuisine) {
          action=p.tool
          const t=mealFor(now(),wording,weather)
          return await written((t.named?'For '+t.meal+', ':t.because?'It’s time for '+t.meal+' and '+t.because+' right now (live weather), so ':'It’s time for '+t.meal+' (India time), so ')+'I started with '+t.cuisine+' dishes'+(l.cap!==undefined?' up to '+rupees(l.cap):'')+
            '.'+tagLimit+' Would you like one of these, or is there a dish or cuisine you’d prefer?',t.meal,
            'I started with '+t.cuisine+' for '+t.meal+(t.named?'':t.because?' because '+t.because:' (India time)')+'.')
        }
        // R29: if only soft preferences (spice, rating, cuisine) emptied the results, search once more without them
        // and say so. Hard limits (price cap, delivery time, diet, allergens, query words) are never relaxed, and
        // every option is still checked by the server and by allowed().
        const soft=(['min_spice','min_rating','cuisine'] as const).filter(k=>args[k]!==undefined)
        if (!state.choices.length&&soft.length&&!suggesting) {
          const relaxed={...args}
          for (const k of soft) delete relaxed[k]
          show(await search(relaxed))
          if (state.choices.length) {
            action=p.tool
            if (wantsDessert&&soft.includes('cuisine')) return say(await besides())
            const what=soft.map(k=>k==='min_spice'?'that spice level':k==='min_rating'?'that rating':'that cuisine').join(' or ')
            return say('Nothing matched '+what+'. These are the closest options that still meet your price, time and diet limits.'+tagLimit+' Which dish would you like?')
          }
        }
        // R29: never dead-end on a dish the city does not serve. Offer clearly labelled substitutes that keep
        // every hard limit; nothing is added until the user picks one, and the request text is not echoed.
        if (!state.choices.length&&args.query!==undefined&&!suggesting) {
          // R32: name the real reason. If a price or time limit applies, check once whether the dish exists without
          // them (diet and allergen tags still apply), so "not on the menu" is never said about a dish that is.
          const limitWords=[...(l.cap!==undefined||args.max_price!==undefined?['price']:[]),
            ...(l.etaMinutes!==undefined||args.max_eta_minutes!==undefined?['delivery time']:[])]
          const inMenu=limitWords.length>0&&(await read<SearchRestaurantsOutput>(p.tool,{query:args.query})).restaurants
            .some(r=>r.is_open&&r.top_dishes.some(d=>allowed(d)&&byDish(d,r,args.query)))
          const broad={...args}
          delete broad.query
          for (const k of soft) delete broad[k]
          const sweet=dessertWords.test(String(args.query))
          if (sweet) show(await search({...broad,cuisine:'Desserts'}))
          const desserts=state.choices.length>0
          if (!desserts) {
            // R39: a savoury request ("biryani") gets savoury alternatives: dessert shops are left out before anything
            // is shown, unless they are all that fits.
            const found=await search(broad)
            const savoury={...found,restaurants:found.restaurants.filter(r=>sweet||plainName(r.cuisine,'')!=='Desserts')}
            show(savoury.restaurants.some(r=>r.is_open&&r.top_dishes.some(d=>allowed(d)))?savoury:found)
          }
          const fits=[...(cart.restrictions.saved.diet!=='nonveg'||l.diets.size?['diet']:[]),...(tagged?['allergen tags']:[])]
          const missing=inMenu
            ? asked(args.query)+' is on the menu, but not within your '+limitWords.join(' and ')+' limit'+(limitWords.length>1?'s':'')+', so I can’t order it.'
            : asked(args.query)+' isn’t on any open menu near you'+(fits.length?' that fits your '+fits.join(' and '):'')+', so I can’t order it.'
          if (state.choices.length) {
            action=p.tool
            return say(missing+(desserts?' Here are desserts':' These are different dishes')+
              ' that still meet your price, time and diet limits. Tap Add on one, or ask for something else.'+
              (forced?' No new dietary restriction was applied or saved by this reply.':'')+tagLimit)
          }
          action=p.tool
          return say(missing+' Nothing else fits your current limits'+(l.cap!==undefined?' (up to '+rupees(l.cap)+')':'')+
            ' either. Try a different dish'+(l.cap!==undefined?' or a higher budget':'')+'.')
        }
        // R53: nothing at all fits: say why, ask about a higher price only when one would help, and add nothing.
        if (!state.choices.length&&!suggesting&&wantsDessert) {
          action=p.tool
          const n=await dessertNote()
          if (n.higher) return say(n.fact+' I haven’t added anything.'+n.ask+tagLimit)
          return say(n.fact+', so I can’t order one'+(n.cap!==undefined?' and a higher price wouldn’t help':'')+
            '. I haven’t added anything. Would you like something else instead?'+tagLimit)
        }
      } else choices((await menu(p.restaurant_id)).map(d=>({d,r:p.restaurant_id})))
      action=p.tool
      if (!state.choices.length) return say('No matching dishes found'+(l.cap!==undefined?' up to '+rupees(l.cap):'')+'. Try a different dish'+(l.cap!==undefined?' or a higher budget':'')+'.')
      if (forced) return say('Here is what matches '+asked(forced)+'. No new dietary restriction was applied or saved by this reply.'+tagLimit+' Which dish would you like?')
      if (cheapFirst) return say('Here are the lowest-priced options'+(l.cap!==undefined?' within your '+rupees(l.cap)+' limit':'')+', cheapest first (from '+rupees(state.choices[0].price)+').'+tagLimit+' Which one would you like?')
      if (mildFirst) return say('Here are the mildest options I found, lowest menu spice level first ('+state.choices.map(c=>c.spice).join(', ')+' out of 5).'+tagLimit+' Which one would you like?')
      if (spicyFirst) return say('Here are the spiciest options I found, highest menu spice level first ('+state.choices.map(c=>c.spice).join(', ')+' out of 5).'+tagLimit+' Which one would you like?')
      if (suggesting && state.tastes.spice) return say('I put '+(state.tastes.spice==='mild'?'milder':'spicier')+' options first using the menu’s spice levels.'+tagLimit+' Which dish would you like?')
      // R33: say what was found and which limits it meets, from controller state (no model or restaurant prose).
      const diet=l.diets.has('jain')?'Jain ':l.diets.has('veg')||cart.restrictions.saved.diet==='veg'?'vegetarian ':
        l.diets.has('eggetarian')||cart.restrictions.saved.diet==='eggetarian'?'eggetarian ':cart.restrictions.saved.diet==='jain'?'Jain ':''
      const n=state.choices.length
      // R34: for restaurant, cuisine or rating requests, say which restaurants the options come from.
      const from=[...new Set(state.choices.map(c=>c.restaurant))].flatMap(id=>seen.has(id)?[{id,...seen.get(id)!}]:[])
      const named=(filters.cuisine!==undefined||filters.min_rating!==undefined||/\brestaurants?\b/.test(wording))&&from.length>0
      const kind=filters.cuisine?plainName(filters.cuisine,'')+' ':''
      const where=groupFrom?' from your group order’s restaurant (dishes you add go into the shared cart)':named?' from '+from.length+' '+kind+'restaurant'+(from.length===1?'':'s')+(filters.min_rating!==undefined?' rated '+filters.min_rating+'+':'')+': '+
        from.slice(0,4).map(r=>r.name+' ('+r.rating.toFixed(1)+'★'+(kind?'':', '+r.cuisine)+')').join(', ')+(from.length>4?' and '+(from.length-4)+' more':''):''
      // R35: the search also matches restaurant names, so say when no shown dish is itself what was asked for.
      const nameless=p.tool==='search_restaurants'&&queryWords.length>0&&!state.choices.some(c=>nameHas(c.name))&&typeof p.args.query==='string'
      const unnamed=nameless?'No dish called '+asked(p.tool==='search_restaurants'?p.args.query:'')+' is on an open menu near you; these come from restaurants whose name matches.':''
      // R61 (D-37): the answer first, in a few words; the cards' Add buttons and the chips give the next step.
      return await written((unnamed?unnamed+' ':'')+'I found '+(n===1?'1 '+diet+'dish':n+' '+diet+'dishes')+(l.cap!==undefined?' up to '+rupees(l.cap):'')+
        (l.etaMinutes!==undefined?', estimated to arrive within '+l.etaMinutes+' min':'')+where+'.'+tagLimit,undefined,unnamed||undefined)
    }
    const rows=cart.items.map(i=>({id:i.dish_id,name:i.name}))
    // R52: "Jeera Rice (D0404)", never a bare id: the page hides the bracketed id (view.ts friendly), agents keep it.
    // The live M6 run found "How many portions of D0404" on screen.
    const dishLabel=(id:string)=>{
      const name=state.choices.find(c=>c.id===id)?.name??rows.find(r=>r.id===id)?.name
      return name?plainName(name,id)+' ('+id+')':id
    }
    if (p.tool==='swap_milder') {
      // R34 (M4): offer milder dishes from the same restaurant. Only the user's next selection of one of them performs
      // the swap, as one atomic add_to_cart with replace_dish_id bound to this cart version (never two writes).
      clearChoices()
      if (!cart.items.length||!raw.restaurant_id) return say('Your cart is empty, so there’s nothing to swap yet. What would you like to eat?')
      if (/\?\s*$/.test(message)&&!/^(?:can|could|would) you\b/i.test(wording)) return clarify('dish')
      const named=namedLine(message,rows)
      // A model-proposed line must be in the cart and agree with any line the message names; otherwise ask.
      // A message that names something no cart line matches ("swap the paneer" with no paneer) is also asked about.
      const unmatched=named===undefined&&!/\b(?:first|second|third|fourth)\b/.test(wording)&&contentWords(message).length>0
      const source=p.dish_id===undefined?named:rows.some(r=>r.id===p.dish_id)&&(named===undefined||named===p.dish_id)&&!unmatched?p.dish_id:undefined
      if (!source) {
        state.swapAsk=true
        return say('Which dish should I swap for something milder: '+cart.items.map(i=>plainName(i.name,i.dish_id)).join(' or ')+'?')
      }
      const dishes=await menu(raw.restaurant_id)
      const from=dishes.find(d=>d.id===source)
      const line=cart.items.find(i=>i.dish_id===source)
      if (!from||!line) throw new Refused()
      const alternatives=ranked(dishes.filter(d=>d.spice_level<from.spice_level&&!rows.some(i=>i.id===d.id))
        .sort((a,b)=>b.spice_level-a.spice_level).map(d=>({d,r:raw.restaurant_id!})))
        .filter(c=>c.price<=(l.cap??Infinity)).slice(0,4)
      action='swap_milder'
      const fromName=plainName(from.name,source)
      if (!alternatives.length) return say('I found no milder dish at this restaurant that fits your limits, so I left '+fromName+' (spice '+from.spice_level+'/5) in your cart.')
      state.choices=alternatives
      emit({type:'choices',choices:drawn(alternatives)})
      state.replace={from:source,quantity:line.quantity,version:cart.version,options:alternatives.map(c=>c.id)}
      return say('Milder options than '+fromName+' (spice '+from.spice_level+'/5): '+
        alternatives.map((c,i)=>(i+1)+'. '+plainName(c.name,c.id)+' ('+rupees(c.price)+', spice '+c.spice+'/5)').join('; ')+
        '. Tap Add on one, or say “the first one”, and I’ll replace '+fromName+' with it'+(line.quantity>1?', keeping '+line.quantity+' portions':'')+'.')
    }
    if (p.tool!=='add_to_cart'||!nonnegative(p.quantity)||p.quantity>50||!['set','add'].includes(p.mode)||
        (!p.quantity&&!removal)) return clarify('request')
    const answer=quantityFor?portions(message):undefined
    if (answer && (p.mode!=='add'||(p.dish_id!==undefined&&p.dish_id!==quantityFor))) return clarify('dish')
    const edited=removal?canonicalRemoval(message)??message:message
    const target=consented?consented.dish:answer?quantityFor:comparison?.winner?.id??
      literalSelection(edited,p.mode==='set'?rows:state.choices,p)
    if (!target||!dishId(target)) return clarify('dish')
    const requested=consented?consented.quantity:answer??editQuantity(edited,p.mode,state.listedQuantity)
    if (p.quantity!==requested) {
      if (p.mode==='set') {
        if (!requested||rows.length!==1) return clarify('quantity')
        state.correctSet={id:target,quantity:requested}
        return say('You asked for '+requested+' portion'+(requested===1?'':'s')+' of '+dishLabel(target)+
          ' but I got a conflicting count of '+p.quantity+'. Nothing changed. To set the quantity, reply “make it '+requested+'”.')
      }
      state.quantityFor=target
      return say('How many portions of '+dishLabel(target)+' would you like to add?')
    }
    // R34: picking one of the milder options offered on the previous turn replaces that line in one versioned write.
    const offer=replacing
    const fromLine=offer&&p.mode==='add'&&!removal&&offer.options.includes(target)&&cart.version===offer.version&&
      (p.quantity===1||p.quantity===offer.quantity)
      ?cart.items.find(i=>i.dish_id===offer.from&&i.quantity===offer.quantity):undefined
    const swap=fromLine&&!cart.items.some(i=>i.dish_id===target)?fromLine:undefined
    const quantity=swap?swap.quantity:p.quantity
    const expected=new Map(cart.items.map(i=>[i.dish_id,{quantity:i.quantity,price:i.unit_price}]))
    let expectedRestaurant=raw.restaurant_id
    if (removal) {
      expected.delete(target)
      if (!expected.size) expectedRestaurant=null
    }
    if (!removal) {
      const restaurant=p.mode==='set'?raw.restaurant_id:state.choices.find(i=>i.id===target)?.restaurant
      if (!restaurant) return clarify('restaurant')
      const dishes=await menu(restaurant)
      if (comparison) {
        // Do not silently select a new winner after prices or availability change.
        // The comparison is over the last displayed list only, at most eight options.
        const menus=new Map([[restaurant,dishes]])
        for (const option of state.choices) {
          if (!menus.has(option.restaurant)) menus.set(option.restaurant,await menu(option.restaurant))
          const currentDish=menus.get(option.restaurant)?.find(d=>d.id===option.id)
          const metric=comparison.metric
          const score=metric==='price'?currentDish?.price:metric==='eta'?currentDish?.eta_minutes:currentDish?.spice_level
          if (!currentDish||!allowed(currentDish)||!onTime(currentDish)||score!==option[metric]) {
            clearChoices()
            return say('The menu changed since I showed it, so I didn’t change your cart. Ask me for the menu again and pick from the fresh list.')
          }
        }
      }
      const dish=dishes.find(d=>d.id===target)
      if (!dish || !allowed(dish)) return say(hold)
      const selected=p.mode==='add'?state.choices.find(i=>i.id===target):undefined
      const shown=p.mode==='set'?cart.items.find(i=>i.dish_id===target)?.unit_price:selected?.price
      if (shown!==dish.price || (selected && (!onTime(dish) || selected.name!==dish.name || selected.spice!==dish.spice_level ||
          selected.veg!==dish.veg_type || JSON.stringify(selected.allergens)!==JSON.stringify(dish.allergens)))) {
        clearChoices()
        return say('The menu changed since I showed it, so I didn’t change your cart. Ask me for the menu again and pick from the fresh list.')
      }
      const prev=cart.items.find(i=>i.dish_id===target)
      // R57: a price in this same message ("add 2 biryani under ₹500") limits what it adds, not the whole cart.
      if (quantity*dish.price>(l.cap??Infinity)) return say('That adds '+rupees(quantity*dish.price)+', above '+(l.cap!>=0?'the '+rupees(l.cap!)+' you mentioned':'the limit you mentioned')+', so I left your cart as it is. Try a smaller quantity.')
      expectedRestaurant=restaurant
      if (swap) expected.delete(swap.dish_id)
      expected.set(target,{quantity:quantity+(p.mode==='add'?prev?.quantity??0:0),price:dish.price})
      // R46 (D-17, owner rule): with a recognised allergy, the first add in a chat asks once (unless the profile saved
      // "don't ask me in each chat" and lists every allergen in force). A dish whose name suggests an allergen always
      // asks, once per dish per chat.
      const found=hintOf(dish)
      const increase=p.mode==='add'||quantity>(prev?.quantity??0)
      if (tagged && increase && !consented &&
          ((!state.allergyConsent&&(!cart.restrictions.saved.acknowledged||tagList.some(a=>!cart.restrictions.saved.allergens.includes(a))))||
            (found.length>0&&!(state.hinted??[]).includes(target)))) {
        state.pending={kind:'allergen',dish:target,quantity,mode:p.mode,snapshot,deadline:now()+600_000,
          ...(swap&&offer?{replace:offer}:{})}
        action='consent'
        const savedList=cart.restrictions.saved.allergens.map(a=>a.replaceAll('_',' '))
        const chatList=tagList.filter(a=>!cart.restrictions.saved.allergens.includes(a)).map(a=>a.replaceAll('_',' '))
        const who=[...(savedList.length?['You have '+(savedList.length===1?'a '+savedList[0]+' allergy':'allergies to '+savedList.join(', '))+' saved']:[]),
          ...(chatList.length?[(savedList.length?'you asked':'You asked')+' to avoid '+chatList.join(', ')+' in this chat']:[])].join(' and ')
        const name=plainName(dish.name,'This dish')
        return say(who+'. '+name+'’s menu tags don’t list '+tagWords+', but tags can’t confirm every ingredient or kitchen cross-contact.'+
          (found.length?' Its name suggests '+found.map(a=>ALLERGEN_WORD[a]).join(', ')+', so check with the restaurant first.':'')+
          ' Still add it? Reply yes or no.')
      }
    }
    action=p.mode
    touched=true
    // Pin the trusted turn snapshot even for adds. Never take a model version
    // or fetch a newer one to replay the user's earlier instruction.
    const result=await call('add_to_cart',{dish_id:target,quantity,mode:p.mode,expected_version:cart.version,
      ...(swap?{replace_dish_id:swap.dish_id}:{})})
    if (result.isError && (result.data as {error?:{code?:unknown}}|null)?.error?.code==='CART_CONFLICT') {
      modelTurn=false
      return say('Your cart changed. I did not apply this edit. Review the latest cart and tell me what you want to change.')
    }
    if (result.isError || !result.data || typeof result.data!=='object') throw new Refused()
    // R33: say what changed, from the verified server cart (names only if plain text; else the dish id).
    const removedName=cart.items.find(i=>i.dish_id===target)?.name
    describeEdit=updated=>{
      const label=(name:string|undefined)=>name&&/^[\p{L}\p{N} &'(),.-]{1,60}$/u.test(name)?name:target
      const line=updated.items.find(i=>i.dish_id===target)
      const count=updated.items.reduce((s,i)=>s+i.quantity,0)
      const totalText=updated.items.length?' Your cart total is now '+rupees(updated.total)+' for '+count+(count===1?' item.':' items.'):' Your cart is now empty.'
      const head=removal?'Removed '+label(removedName)+'.':swap?'Swapped '+plainName(swap.name,swap.dish_id)+' for '+line?.quantity+' × '+label(line?.name)+
        ' ('+rupees(line?.unit_price??0)+' each).':p.mode==='add'?'Added '+quantity+' × '+label(line?.name)+' ('+rupees(line?.unit_price??0)+' each).':
        'Updated '+label(line?.name)+' to '+line?.quantity+'.'
      return head+totalText+(updated.items.length&&!updated.blocked?' Say “checkout” when you’re ready to review the order.':'')
    }
    // A later writer may still change the cart after commit. Verify before reporting success.
    verifyEdit=(updated,restaurant)=>updated.version===cart.version+1 && restaurant===expectedRestaurant &&
      updated.items.length===expected.size && new Set(updated.items.map(i=>i.dish_id)).size===expected.size &&
      updated.items.every(i=>{
        const line=expected.get(i.dish_id)
        return line?.quantity===i.quantity && line.price===i.unit_price
      })
  } catch (e) {
    failed=true
    modelTurn=false
    state.pending=undefined
    if (e instanceof AllergyChanged) {
      clearChoices()
      state.history=[]
      say(allergyChanged)
      return emit({type:'cart',cart:null})
    }
    say(touched?uncertain:e instanceof Refused?'That request was declined by the ordering service. Review your cart and restrictions, or say “show my cart”.':'Genie couldn’t complete that step, and nothing was placed. Tap Refresh or say “show my cart”, then try again, for example “checkout” or “veg biryani under 300”.')
    if (!cartRead) emit({type:'cart',cart:null})
  } finally {
    if (!missed && !syncTurn) state.misses=0
    if (touched) {
      clearChoices()
      try {
        const updated=await current()
        if (verifyEdit) say(verifyEdit(updated.cart,updated.raw.restaurant_id)?describeEdit?.(updated.cart)??'Check the updated cart.':uncertain)
      } catch { failed=true;state.pending=undefined;emit({type:'cart',cart:null});say('Cart unavailable. Refresh before continuing.') }
    }
    const hour=new Date(now()+19_800_000).getUTCHours()
    if (!syncTurn) state.turns=(state.turns??0)+1
    state.next=syncTurn||signal.aborted?[]:suggestNext(state,latestCart,{model:!!model,checkout:tools.checkout,failed,mildShown:mildFirst,ai:aiNext,said:message,hour})
    state.guess=undefined
    // R44: the AI writes the chips and predicts the next message, unless code must decide them (an approval or a
    // quantity question, any pause or safety question, a failed turn) or quota is nearly gone (suggest.ts).
    const suggester=model?.suggester
    const level=suggester&&latestCart&&!syncTurn&&!signal.aborted&&!failed&&state.next.length&&!state.pending&&!state.quantityFor&&
      !reviewPending(state,latestCart,tools.checkout)?
      suggester.tier():'off'
    if (suggester&&latestCart&&level!=='off') {
      const input=suggestInput(level,state,latestCart,message,action,{meal:mealFor(now()).meal,weather:weather?.kind,more:!!state.more?.left})
      const picks=mergeChips(await suggester.suggest(input,signal).catch(()=>[] as string[]),state.next,message)
      if (picks.length&&!signal.aborted) {state.next=picks;state.guess=picks[0];state.nextFrom='ai'}
    }
    // Never turn a local clarification, refusal, approval or failed read into a later disclosure.
    if (modelTurn && !signal.aborted && saved && !pausesForAllergy(saved,state.limits))
      state.history=[...state.history.slice(-9),{message:resumed??message,action}]
  }
}
