// Session-local tastes only. Never turn a menu name into a dietary fact.
import type {Choice} from './contract.ts'
import type {Diet} from '../domain/types.ts'
import {ORDER_STATUSES,type OrderView} from '../domain/checkout-types.ts'

const foods=new Set('rice curry paneer biryani pizza dosa idli chaat roti dal chicken'.split(' '))
const clean=(s:string)=>s.normalize('NFKC').toLowerCase().replaceAll('’',"'").trim().replace(/\s+/g,' ').replace(/[.!?]+$/,'')
export type Tastes={like?:string,also?:string[],dislikes:Set<string>,spice?:'mild'|'spicy'}
export const tastes=():Tastes=>({dislikes:new Set()})

const TASTY='(?:nice|good|tasty|yummy|great|delicious)'
const HUNGRY=new RegExp('^(?:(?:hi|hey|hello),? )?(?:'+
  "(?:i'm|i am|im) (?:so |really |very )?(?:hungry|starving|famished)(?:,? (?:let's|lets) order something "+TASTY+')?'+
  '|starving|feed me|surprise me|cheer me up(?: with (?:some )?food)?'+
  '|(?:mujhe )?(?:bahut )?(?:bhook|bhukh|bhuk) lagi (?:hai|h)|(?:kuch|something) (?:accha|acha|achha|tasty|badhiya) (?:khilao|khila do)'+
  "|(?:i want |give me |get me |order |let's order |lets order )?something "+TASTY+'(?: to eat)?(?: for (?:breakfast|lunch|dinner))?'+
  ')$')

export function preferenceTurn(text:string) {
  const s=clean(text)
  const command=s.replace(/^please,? /,'').replace(/,? please$/,'').replace(/(?<=[a-z'])[?.!]+$/,'')
  const off=/^(?:stop using|forget|don't use|do not use|turn off|disable) (?:my )?order history\b(.*)$/.exec(command)
  if (off) return {kind:'historyOff',rest:off[1].replace(/^(?:,? (?:and |but )?)/,'')} as const
  if (/^use (?:my )?order history$/.test(command))
    return {kind:text.normalize('NFKC').includes('?')?'historyInfo':'historyOn'} as const
  if (s==='reset tastes') return {kind:'resetTastes'} as const
  // R34: broader suggestion phrasing (time-of-day suggestions) and restaurant-scoped usual ("my usual from Meghana's").
  if (/^(?:what (?:do|would) you (?:recommend|suggest)|recommend (?:me )?something(?: to eat)?|suggest something(?: to eat)?|any (?:suggestions|recommendations)|what should i (?:order|eat|have)(?: now| today| tonight| for (?:breakfast|lunch|dinner))?|i don't know what to (?:eat|order)|what(?:'s| is) good (?:today|now|tonight))$/.test(command)) return {kind:'suggest'} as const
  // R35: plain hunger and "surprise me" phrasing suggests food instead of asking for a dish. Whole-message matches
  // only, with no free text, so a message that also states a restriction never takes this route.
  if (HUNGRY.test(command)) return {kind:'suggest'} as const
  const usual=/^(?:what do i (?:usually order|usually get|order most(?: often)?)|(?:what(?:'s| is) )?(?:my|the) usual|(?:show me |order |get me |get )?(?:my|the) usual)(?: (?:from|at) ([a-z0-9][a-z0-9' ]{0,40}?))?\??$/.exec(command)
  if (usual) return {kind:'usual',restaurant:usual[1]?.trim()} as const
  if (/^(?:i am|i'm|im) not (?:a )?(?:vegetarian|veg|jain|eggetarian)$/.test(s)) return {kind:'negated'} as const
  // Only split a fully understood preference prefix. The entire exclusion
  // (including any trailing list or unfamiliar term) goes to the safety parser.
  const mixed=/^(.+?)(?:,? (?:and|but) |, )((?:(?:i am|i'm|im|am) )?(?:allergic to|not able to eat|unable to eat|no|avoid|without) .+)$/.exec(s)
  const parts=(mixed?.[1]??s).split(/,? (?:and|but) |, /)
  const changes:{food:string,negative:boolean,continued?:boolean}[]=[]
  const diets:Diet[]=[]
  for (const [index,part] of parts.entries()) {
    const diet=/^(?:i am|i'm|im) (?:a )?(veg|vegetarian|jain|eggetarian)$/.exec(part)
    if (diet) {
      diets.push(diet[1]==='vegetarian'?'veg':diet[1] as Diet)
      continue
    }
    const clause=index>0&&!part.startsWith('i ')?'i '+part:part
    const previous=changes.at(-1)
    if (previous && foods.has(previous.food) && foods.has(part)) {
      changes.push({food:part,negative:previous.negative,continued:true})
      continue
    }
    const m=/^i (like|love|prefer|dislike|hate|don't like|do not like) ([a-z]+)(?: food| dishes)?$/.exec(clause)
    if (!m || (!foods.has(m[2]) && !['mild','spicy'].includes(m[2]))) return
    changes.push({food:m[2],negative:!['like','love','prefer'].includes(m[1])})
  }
  return {kind:'statement',diets,changes,exclusion:mixed?.[2]} as const
}

export function updateTastes(t:Tastes,changes:{food:string,negative:boolean,continued?:boolean}[]){
  for (const {food,negative,continued} of changes) {
    if (food==='mild'||food==='spicy') {
      t.spice=negative?(food==='spicy'?'mild':'spicy'):food
    } else if (negative) {
      t.dislikes.add(food)
      t.also=t.also?.filter(other=>other!==food)
      if (t.like===food) t.like=t.also?.shift()
    } else {
      t.dislikes.delete(food)
      if (continued && t.like) t.also=[...new Set([...(t.also??[]),food])].filter(other=>other!==t.like)
      else {t.like=food;t.also=[]}
    }
  }
}

function named(c:Choice,word:string) {return clean(c.name).split(/[^a-z]+/).includes(word)}
const liked=(t:Tastes,c:Choice)=>t.like&&(named(c,t.like)||t.also?.some(food=>named(c,food)))
export function fitsTaste(t:Tastes,c:Choice,ranked:Choice[]) {
  return (!t.like||liked(t,c))&&(!t.spice||ranked[0]?.spice===c.spice)
}
export function rank(t:Tastes,options:Choice[]) {
  const score=(c:Choice)=>(liked(t,c)?10:0)+(t.spice==='mild'?-c.spice:t.spice==='spicy'?c.spice:0)
  return options.filter(c=>![...t.dislikes].some(food=>named(c,food))).sort((a,b)=>score(b)-score(a))
}

// Count once per distinct non-cancelled order. Never use cart contents, chat text or model assertions.
export async function frequent(ids:string[],track:(id:string)=>Promise<OrderView>) {
  const counts=new Map<string,{id:string,restaurant:string,count:number}>()
  for (const id of new Set(ids)) {
    const order=await track(id)
    if (order.order_id!==id) throw Error()
    if (order.status==='CANCELLED') continue
    if (!ORDER_STATUSES.includes(order.status)||order.cancelled_at!==null||
        !/^R\d{3}$/.test(order.restaurant_id)||!Array.isArray(order.items)||!order.items.length) throw Error()
    for (const dish of new Set(order.items.map(i=>i.dish_id))) {
      if (!/^D\d{4}$/.test(dish)) throw Error()
      const key=order.restaurant_id+'/'+dish
      counts.set(key,{id:dish,restaurant:order.restaurant_id,count:(counts.get(key)?.count??0)+1})
    }
  }
  const [top,next]=[...counts.values()].sort((a,b)=>b.count-a.count)
  if (top && top.count>=2 && next?.count!==top.count) return top
}

export type Usual = {orders:number,scoped:number,restaurantName?:string,
  top?:{id:string,restaurant:string,name?:string,count:number},tied?:{id:string,name?:string}[],last?:{id:string,name?:string}}
/** R34 (G2): "my usual" or "my usual from <restaurant>", from verified non-cancelled orders only (same checks as
 *  frequent). A usual needs the same dish in at least two distinct orders; a tie is reported, never broken silently.
 *  `scope` matches a restaurant id or every word of the restaurant's name as returned by track_order. */
export async function usual(ids:string[],track:(id:string)=>Promise<OrderView>,scope?:string):Promise<Usual> {
  const orders:OrderView[]=[]
  for (const id of new Set(ids)) {
    const order=await track(id)
    if (order.order_id!==id) throw Error()
    if (order.status==='CANCELLED') continue
    if (!ORDER_STATUSES.includes(order.status)||order.cancelled_at!==null||
        !/^R\d{3}$/.test(order.restaurant_id)||!Array.isArray(order.items)||!order.items.length) throw Error()
    if (order.items.some(i=>!/^D\d{4}$/.test(i.dish_id))) throw Error()
    orders.push(order)
  }
  const words=scope?.replace(/'s\b/g,'').split(/[^a-z0-9]+/).filter(w=>w.length>1)??[]
  const nameWords=(o:OrderView)=>typeof o.restaurant_name==='string'?o.restaurant_name.toLowerCase().split(/[^a-z0-9]+/):[]
  const scoped=scope?orders.filter(o=>o.restaurant_id.toLowerCase()===scope.trim()||
    (words.length>0&&words.every(w=>nameWords(o).includes(w)))):orders
  const counts=new Map<string,{id:string,restaurant:string,name?:string,count:number,last:number}>()
  scoped.forEach((o,index)=>{
    for (const item of new Map(o.items.map(i=>[i.dish_id,i])).values()) {
      const key=o.restaurant_id+'/'+item.dish_id
      counts.set(key,{id:item.dish_id,restaurant:o.restaurant_id,name:item.name,count:(counts.get(key)?.count??0)+1,last:index})
    }
  })
  const sorted=[...counts.values()].sort((a,b)=>b.count-a.count||b.last-a.last)
  const [top,next]=sorted
  const lastOrder=scoped.at(-1)
  const result:Usual={orders:orders.length,scoped:scoped.length,restaurantName:scope&&lastOrder?lastOrder.restaurant_name:undefined,
    last:lastOrder?{id:lastOrder.items[0].dish_id,name:lastOrder.items[0].name}:undefined}
  if (!top||top.count<2) return result
  if (next?.count===top.count) return {...result,tied:sorted.filter(c=>c.count===top.count).slice(0,3).map(c=>({id:c.id,name:c.name}))}
  return {...result,top}
}
