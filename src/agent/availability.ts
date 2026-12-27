// Client-side presentation. A sync must finish with a cursor and a cart before
// the composer can be used. A failed turn never triggers an automatic retry.
import {STARTER_PROMPTS} from './starters.ts'
import {ALLERGENS,BRIEF_TOOL_NAMES,DIETS,VEG_TYPES} from '../domain/types.ts'
import {NEXT_PROMPTS,type Event} from './contract.ts'
import {chipText} from './suggest.ts'

type Done=Extract<Event,{type:'done'}>
export type Update=Exclude<Event,Done>
type Failure='service'|'signedOut'|'origin'|'stale'|'cart'|'interrupted'|'rejected'
export type Availability={kind:'checking'|Failure,ready:null,modelDisabled?:boolean}|{kind:'ready',ready:Done}

const problems:Record<Failure,{title:string,detail:string,cart:string}>={
  service:{title:'Service unavailable',detail:'Genie can’t reach the account or cart service. Please try again later.',cart:'The service couldn’t load your cart.'},
  signedOut:{title:'Sign in to see your cart',detail:'Your cart and delivery preferences are available after sign-in.',cart:'Sign in to load your cart.'},
  origin:{title:'Address not enabled',detail:'Open Genie at the configured app address.',cart:'Cart access is blocked at this address.'},
  stale:{title:'Session changed',detail:'Another turn may be in progress. Refresh your cart before continuing.',cart:'Refresh to get the latest cart.'},
  cart:{title:'Cart service unavailable',detail:'Genie couldn’t verify your cart. Check it before repeating any changes.',cart:'Your cart couldn’t be loaded.'},
  interrupted:{title:'Connection interrupted',detail:'Refresh to check the latest cart. No action was retried.',cart:'Your latest cart couldn’t be verified.'},
  rejected:{title:'Request declined',detail:'Genie couldn’t accept this request. Reload the page to start again.',cart:'Your cart wasn’t loaded.'},
}

export function presentation(state:Availability) {
  const disabled='Chat and checkout are disabled. No model is connected.'
  if (state.kind==='checking') return {title:'Twiggy Genie',detail:'Checking your session and cart…',cart:'Checking your cart…',notice:'Chat and checkout are unavailable while Genie connects.'}
  if (state.kind!=='ready') return {...problems[state.kind],notice:state.modelDisabled?disabled:'Chat and checkout are unavailable.'}
  if (!state.ready.model) return {title:'Your cart is ready',detail:'You can review the cart and your delivery preferences here.',cart:'',notice:disabled}
  if (!state.ready.checkout) return {title:'What’s for dinner?',detail:'Find a dish and adjust portions in your cart.',cart:'',notice:'Chat is available. Checkout is disabled.'}
  return {title:'What’s for dinner?',detail:'Find a dish, adjust portions and review your order. Genie waits for your yes before placing it.',cart:'',notice:'Chat and checkout are connected.'}
}

// A stream is untyped at runtime. Check every field consumed by the view before
// forwarding a frame, including lists rendered before the final cursor arrives.
const record=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v)
const text=(v:unknown):v is string=>typeof v==='string' && !!v.trim()
const amount=(v:unknown):v is number=>typeof v==='number' && Number.isSafeInteger(v) && v>=0
const dish=(v:unknown)=>text(v) && /^D\d{4}$/.test(v)
const member=(values:readonly string[],v:unknown)=>text(v) && values.includes(v)
const tags=(values:readonly string[],v:unknown)=>Array.isArray(v) && v.every(t=>member(values,t))

function validLines(items:unknown,total:unknown) {
  if (!Array.isArray(items)||!amount(total)) return false
  const ids=new Set<string>()
  let sum=0
  for (const i of items) {
    if (!record(i)||!text(i.dish_id)||!dish(i.dish_id)||ids.has(i.dish_id)||!text(i.name)||
        !amount(i.quantity)||i.quantity<1||i.quantity>50||!amount(i.unit_price)||
        !amount(i.line_total)||i.quantity*i.unit_price!==i.line_total) return false
    ids.add(i.dish_id)
    sum+=i.line_total
  }
  return sum===total
}

function validCart(c:unknown) {
  if (!record(c)||!amount(c.version)||!amount(c.budget)||typeof c.blocked!=='boolean'||
      !validLines(c.items,c.total)||!record(c.restrictions)) return false
  const {saved,chat,blockedItems,guestDiet}=c.restrictions
  return Array.isArray(blockedItems)&&blockedItems.every(dish)&&(guestDiet===undefined||(Array.isArray(guestDiet)&&guestDiet.every(dish)))&&
    record(saved)&&member(DIETS,saved.diet)&&tags(ALLERGENS,saved.allergens)&&typeof saved.unknown==='boolean'&&
    record(chat)&&tags(DIETS,chat.diets)&&tags(ALLERGENS,chat.allergens)&&typeof chat.unverified==='boolean'&&
    (chat.clarifyFood===undefined||text(chat.clarifyFood))&&(chat.clarifyRequest===undefined||chat.clarifyRequest===true)&&(chat.etaMinutes===undefined||amount(chat.etaMinutes))
}

/** R58: the body of a read-only cart refresh ({type:'cart',cart}), validated like a streamed cart frame. */
export function cartFrame(e:unknown):Extract<Event,{type:'cart'}>['cart']|undefined {
  return record(e)&&e.type==='cart'&&e.cart!==null&&validFrame(e)?(e as Extract<Event,{type:'cart'}>).cart:undefined
}

function validFrame(e:unknown):e is Event {
  if (!record(e)) return false
  switch (e.type) {
    case 'cart': return e.cart===null||validCart(e.cart)
    case 'text': return text(e.text)
    case 'order': return typeof e.order_id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(e.order_id)
    case 'trace': return member(BRIEF_TOOL_NAMES,e.tool)&&member(['calling','ok','refused','unknown'],e.status)
    case 'choices': return Array.isArray(e.choices)&&e.choices.length<=8&&e.choices.every(c=>
      record(c)&&dish(c.id)&&text(c.restaurant)&&/^R\d{3}$/.test(c.restaurant)&&text(c.name)&&
      amount(c.price)&&amount(c.spice)&&c.spice<=5&&member(VEG_TYPES,c.veg)&&tags(ALLERGENS,c.allergens)&&
      (c.eta===null||amount(c.eta))&&(c.hint===undefined||(text(c.hint)&&/^Name suggests [a-z, ]{2,60}$/.test(c.hint))))
    case 'preview': {
      const p=e.summary
      return typeof e.again==='boolean'&&record(p)&&Array.isArray(p.items)&&p.items.length>0&&
        validLines(p.items,p.total)&&text(p.address)&&amount(p.eta)&&text(p.expires)&&Number.isFinite(Date.parse(p.expires))&&
        tags(['ABOVE_2000','OVER_BUDGET'],p.reasons)&&(p.restaurant===undefined||text(p.restaurant))&&
        (p.closing===undefined||(record(p.closing)&&text(p.closing.restaurant)&&typeof p.closing.at==='string'&&
          /^\d{2}:\d{2}$/.test(p.closing.at)&&amount(p.closing.minutes)&&p.closing.minutes>=1&&p.closing.minutes<=60))
    }
    case 'done': return text(e.cursor)&&typeof e.model==='boolean'&&typeof e.checkout==='boolean'&&typeof e.useHistory==='boolean'&&
      (e.next===undefined||(Array.isArray(e.next)&&e.next.length<=3&&new Set(e.next).size===e.next.length&&
        e.next.every(p=>(NEXT_PROMPTS as readonly unknown[]).includes(p)||chipText(p)===p)))&&
      // R44: the predicted next message is always the first chip.
      (e.guess===undefined||(typeof e.guess==='string'&&chipText(e.guess)===e.guess&&e.next?.[0]===e.guess))&&
      (e.starters===undefined||(Array.isArray(e.starters)&&e.starters.length<=4&&new Set(e.starters).size===e.starters.length&&
        e.starters.every(p=>(STARTER_PROMPTS as readonly unknown[]).includes(p))))
    default: return false
  }
}

export async function readChat(response:Response,receive:(event:Update)=>void):Promise<Availability> {
  const failure=(kind:Failure):Availability=>({kind,ready:null,modelDisabled:response.headers.get('X-Genie-Chat')==='disabled'})
  if (response.status===401) return failure('signedOut')
  if (response.status===403) return failure('origin')
  if (response.status===409) return failure('stale')
  if (response.status>=500) return failure('service')
  if (!response.ok) return failure('rejected')
  let ready:Done|undefined
  let cartSeen=false
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined
  try {
    reader=response.body?.getReader()
    if (!reader) return failure('interrupted')
    // Split before decoding. A bad byte in a later line must not erase an
    // already complete order result that happened to share the same chunk.
    const decoder=new TextDecoder('utf-8',{fatal:true})
    const frame=new Uint8Array(128*1024)
    let size=0
    for (;;) {
      const {done,value}=await reader.read()
      if (done) break
      let start=0
      while (start<value.length) {
        const lf=value.indexOf(10,start)
        const end=lf<0?value.length:lf
        if (size+end-start>frame.length) return failure('interrupted')
        frame.set(value.subarray(start,end),size)
        size+=end-start
        if (lf<0) break
        start=lf+1
        if (!size) continue
        if (ready) return failure('interrupted')
        const event:unknown=JSON.parse(decoder.decode(frame.subarray(0,size)))
        size=0
        if (!validFrame(event)) return failure('interrupted')
        if (event.type==='done') ready=event
        else {
          receive(event)
          if (event.type==='cart') {
            if (!event.cart) return failure('cart')
            cartSeen=true
          }
        }
      }
    }
    if (size||!ready||!cartSeen) return failure('interrupted')
    return {kind:'ready',ready}
  } catch {
    return failure('interrupted')
  } finally {
    void reader?.cancel().catch(()=>{})
    reader?.releaseLock()
  }
}
