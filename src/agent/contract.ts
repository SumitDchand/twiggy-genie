// Provider-neutral conversation and UI contract. No bearer, raw tool output or checkout IDs cross it.
import type {Allergen,Diet,SearchRestaurantsInput,ToolName,VegType} from '../domain/types.ts'
import type {GenieSuggester} from './suggest.ts'

export type Line = {dish_id:string,name:string,quantity:number,unit_price:number,line_total:number}
export type Cart = {
  version:number,items:Line[],total:number,blocked:boolean,budget:number,
  restrictions:{
    // acknowledged (R32/R46): the user saved "don't ask me in each chat" for the menu-tag rule; dishes whose tags list
    // one of their allergens stay blocked either way.
    saved:{diet:Diet,allergens:Allergen[],unknown:boolean,acknowledged:boolean},
    chat:{diets:Diet[],allergens:Allergen[],unverified:boolean,clarifyFood?:string,clarifyRequest?:true,etaMinutes?:number},
    blockedItems:string[],
    /** R59: group-order lines outside the host's diet, allowed because guests added them (held to the guest's own diet). */
    guestDiet?:string[],
  },
}
export type Choice = {
  id:string,name:string,restaurant:string,price:number,spice:number,
  veg:VegType,allergens:Allergen[],eta:number|null,
  place?:string, // R41: the restaurant's display name, for the card (restaurant stays the id)
  hint?:string, // R46: "Name suggests wheat" (nameHints.ts): the name usually means an allergen its tags don't list
}
// R37: closing is present only when the restaurant's listed hours end within 60 minutes (from preview_order).
export type Summary = {items:Line[],total:number,eta:number,address:string,expires:string,reasons:string[],
  restaurant?:string, // R59: the restaurant's plain name, for the review page
  closing?:{restaurant:string,at:string,minutes:number}}
export type Event =
  | {type:'trace',tool:ToolName,status:'calling'|'ok'|'refused'|'unknown'}
  | {type:'cart',cart:Cart|null}
  | {type:'choices',choices:Choice[]}
  | {type:'preview',summary:Summary,again:boolean}
  // R61 (D-37): note: the menu-tag caution of a reply that shows dishes or a review; the page draws it on its own line.
  | {type:'text',text:string,note?:string}
  | {type:'order',order_id:string} // R31: a placed order; the page opens its live tracking feed
  // R35: next?: 0–3 suggested next prompts (R37: up to 3, for "Show more") (tap to send), chosen by code from NEXT_PROMPTS. R37: while an approval is
  // pending they are exactly "Yes" and "No", which send the same plain words a typed reply would.
  // R39: starters? (only on the read-only sync): the intro chips, with a first food chip that exists in the user's city.
  // R44: next may also hold chips the AI wrote (checked by suggest.ts chipText); guess (only then) is next[0], the
  // predicted next message the page shows in the message box.
  | {type:'done',cursor:string,model:boolean,checkout:boolean,useHistory:boolean,next?:string[],guess?:string,starters?:string[]}

/** R35: the closed list of suggested next prompts. Each is a command the controller handles without guessing. */
export const NEXT_PROMPTS=['Add the first one','Something mild','Surprise me','Checkout','Show my cart','Where is my order?','1','2','Yes','No','Show more',
  // R44: code's mood, history and rotating general chips (suggest.ts GENERAL_CHIPS).
  'Something sweet','Something spicy','Healthy options','Chinese food','My usual',
  // R59: only while Genie's "keep every item?" question is open (genie.ts REVIEW_CHIPS); never an AI pick.
  'Preview all items'] as const
/** R37: answers to a pending approval. Only code offers them, only while that approval is pending; an AI planner can
 *  never pick them (they are not in its chip list). */
export const CONSENT_PROMPTS=['Yes','No'] as const
/** R59: chips only code offers (an AI planner's chip list leaves these out, like CONSENT_PROMPTS). */
export const CODE_ONLY_PROMPTS=['Yes','No','Preview all items'] as const
/** R59: the chip that continues Genie's "keep every item?" question; in the browser it opens Review order. */
export const PREVIEW_ALL='Preview all items'
export type NextPrompt=typeof NEXT_PROMPTS[number]

// The model proposes one next action. Only the controller can authorize a placement or cancellation.
export type Proposal =
  | {tool:'clarify',slot:'dish'|'quantity'|'restaurant'|'request'}
  | {tool:'search_restaurants',args:SearchRestaurantsInput}
  | {tool:'get_menu',restaurant_id:string}
  | {tool:'view_cart'}
  | {tool:'add_to_cart',dish_id?:string,quantity:number,mode:'add'|'set'}
  | {tool:'swap_milder',dish_id?:string}
  | {tool:'preview_order',max_total?:number}
  | {tool:'track_order'|'request_cancel',order_id?:string}
  // R35 (layer 1, conversational models only): talk without acting, open-ended suggestions, order history.
  | {tool:'reply',intent:'greeting'|'thanks'|'help'|'out_of_scope'|'chat',text?:string}
  | {tool:'suggest',cuisine?:string,query?:string,spice?:'mild'|'spicy'}
  | {tool:'last_order'}
  | {tool:'usual',restaurant?:string}

export type ModelInput = {
  message:string
  history:{message:string,action:string}[]
  // R35: names are plain catalogue names (never descriptions), so "swap the dosa" can be resolved by the model.
  cart:{id:string,name?:string,quantity:number,price:number}[]
  choices:{id:string,name?:string,restaurant:string,price:number,spice:number}[]
  // R35: budget, this chat's limits and the India-time meal. Never diet, allergens, address or account data: diet and
  // allergy rules are applied by code, and a diet (for example Jain) can reveal religion (data minimisation, R16).
  profile?:{budget:number,cap:number|null,etaMinutes:number|null,meal:string}
}
/** R35 layer 3: writes the reply for search and suggestion results from facts only. Code checks the text. */
export type WriterInput = {
  message:string, meal?:string, cap:number|null,
  options:{name:string,restaurant:string,price:number,rating:number|null,spice:number,eta:number|null}[],
}
export interface GenieWriter {
  write(input:WriterInput,signal:AbortSignal):Promise<string>
}
export interface GenieModel {
  /** next (R35 hybrid chips, AI planners only): up to 2 picks from NEXT_PROMPTS. Code keeps only picks that fit the
   *  state the turn leaves behind, and uses its own picks otherwise. */
  decide(input:ModelInput,signal:AbortSignal):Promise<Proposal&{next?:NextPrompt[]}>
  /** R35: an AI planner that can reply and suggest; it sees ordinary messages before the rule routes do. */
  conversational?:boolean
  /** R35: used when decide() fails (timeout, rate limit, provider error), for the same message. */
  fallback?:GenieModel
  /** R35 layer 3 (optional). */
  writer?:GenieWriter
  /** R35 hybrid chips (planner picks from NEXT_PROMPTS; no longer set from the environment since R44). */
  aiChips?:boolean
  /** R44: writes the next-step chips and predicts the next message, at a level set by remaining quota (suggest.ts). */
  suggester?:GenieSuggester
}
export interface Tools {
  checkout:boolean
  call(name:ToolName,args:Record<string,unknown>):Promise<{isError:boolean,data:unknown}>
}
