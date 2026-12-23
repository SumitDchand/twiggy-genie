// Session-local tastes only. Never turn a menu name into a dietary fact.
import type {Choice} from './contract.ts'
import type {Diet} from '../domain/types.ts'
import {ORDER_STATUSES,type OrderView} from '../domain/checkout-types.ts'

const foods=new Set('rice curry paneer biryani pizza dosa idli chaat roti dal chicken'.split(' '))
const clean=(s:string)=>s.normalize('NFKC').toLowerCase().replaceAll('’',"'").trim().replace(/\s+/g,' ').replace(/[.!?]+$/,'')
export type Tastes={like?:string,also?:string[],dislikes:Set<string>,spice?:'mild'|'spicy'}
export const tastes=():Tastes=>({dislikes:new Set()})

export function preferenceTurn(text:string) {
  const s=clean(text)
  const command=s.replace(/^please,? /,'').replace(/,? please$/,'')
  const off=/^(?:stop using|forget|don't use|do not use|turn off|disable) (?:my )?order history\b(.*)$/.exec(command)
  if (off) return {kind:'historyOff',rest:off[1].replace(/^(?:,? (?:and |but )?)/,'')} as const
  if (/^use (?:my )?order history$/.test(command))
    return {kind:text.normalize('NFKC').includes('?')?'historyInfo':'historyOn'} as const
  if (s==='reset tastes') return {kind:'resetTastes'} as const
  if (/^(?:what (?:do|would) you recommend|recommend (?:me )?something|any suggestions|what should i order)$/.test(s)) return {kind:'suggest'} as const
  if (/^(?:what do i (?:usually order|order most(?: often)?)|what(?:'s| is) my usual|(?:show me |order )?my usual)$/.test(s)) return {kind:'usual'} as const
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
