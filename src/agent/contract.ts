// Provider-neutral conversation and UI contract. No bearer, raw tool output or checkout IDs cross it.
import type {Allergen,Diet,SearchRestaurantsInput,ToolName,VegType} from '../domain/types.ts'

export type Line = {dish_id:string,name:string,quantity:number,unit_price:number,line_total:number}
export type Cart = {
  version:number,items:Line[],total:number,blocked:boolean,budget:number,
  restrictions:{
    // acknowledged (R32): the user saved tag-based ordering for these allergens; dishes whose tags list one stay blocked.
    saved:{diet:Diet,allergens:Allergen[],unknown:boolean,acknowledged:boolean},
    chat:{diets:Diet[],allergens:Allergen[],unverified:boolean,cap:number|null,clarifyFood?:string,clarifyRequest?:true,etaMinutes?:number},
    blockedItems:string[],
  },
}
export type Choice = {
  id:string,name:string,restaurant:string,price:number,spice:number,
  veg:VegType,allergens:Allergen[],eta:number|null,
}
export type Summary = {items:Line[],total:number,eta:number,address:string,expires:string,reasons:string[]}
export type Event =
  | {type:'trace',tool:ToolName,status:'calling'|'ok'|'refused'|'unknown'}
  | {type:'cart',cart:Cart|null}
  | {type:'choices',choices:Choice[]}
  | {type:'preview',summary:Summary,again:boolean}
  | {type:'text',text:string}
  | {type:'order',order_id:string} // R31: a placed order; the page opens its live tracking feed
  | {type:'done',cursor:string,model:boolean,checkout:boolean,useHistory:boolean}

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

export type ModelInput = {
  message:string
  history:{message:string,action:string}[]
  cart:{id:string,quantity:number,price:number}[]
  choices:{id:string,restaurant:string,price:number,spice:number}[]
}
export interface GenieModel {
  decide(input:ModelInput,signal:AbortSignal):Promise<Proposal>
}
export interface Tools {
  checkout:boolean
  call(name:ToolName,args:Record<string,unknown>):Promise<{isError:boolean,data:unknown}>
}
