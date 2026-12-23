import {compareShown,discoveryQuantity,editQuantity,literalSelection,portions} from './selection.ts'
import {fitsTaste,frequent,preferenceTurn,rank,tastes,updateTastes} from './preferences.ts'
import type {OrderView} from '../domain/checkout-types.ts'
import type {CartView,DishView,GetMenuOutput,SearchRestaurantsOutput,ToolName} from '../domain/types.ts'
import type {Cart,Choice,Event,GenieModel,ModelInput,Proposal,Summary,Tools} from './contract.ts'
import {cartData,coverAllergens,eligible,foodOnly,limits,lines,nonnegative,normalizeLexicon,pausesForAllergy,requestedConflict,restrict} from './safety.ts'

type Approval = {kind:'cancel',order:string}|{
  kind:'place',confirmation:string,challenge?:string,preview:Summary,snapshot:string,deadline:number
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
  }
}
export type Conversation=ReturnType<typeof newConversation>
type Options = {
  model:GenieModel|null, tools:Tools, emit:(e:Event)=>void, signal:AbortSignal,
  now?:()=>number, profileVersion:number
}
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v)
const dishId=(v:unknown):v is string=>typeof v==='string'&&/^D\d{4}$/.test(v)
const restaurantId=(v:unknown):v is string=>typeof v==='string'&&/^R\d{3}$/.test(v)
const questions={
  dish:'Which dish do you mean?', quantity:'How many portions would you like?',
  restaurant:'Which restaurant should I use?',request:'What would you like to order?',
}
class Refused extends Error {}
class AllergyChanged extends Error {}
const expired='That approval is no longer valid. Ask for a fresh preview.'
const unavailable='Ordering isn’t switched on for this site yet, but your cart is saved and you can keep browsing.'
const chatScope=' Restrictions you mention here apply only in this conversation and are not automatically saved. For other sessions, save any allergies in your delivery profile.'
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
const swapUnavailable='Automatic swaps are unavailable. I didn’t edit your cart. Ask for the menu to make a separate choice.'
// R31d: name what was asked for when it is not on any menu, and why nothing was ordered. Only a plain word phrase is
// echoed (never model or restaurant text), and dessert-type requests fall back to desserts first.
const asked=(q:unknown)=>typeof q==='string'&&/^[a-z][a-z ]{1,40}$/i.test(q.trim())?'“'+q.trim()+'”':'That dish'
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

export function rememberRestrictions(state:Conversation,message:string) {
  state.reviewAll=undefined
  if (!message||approvalWords.test(message)||stopWords.test(message)||reviewWords.test(message)||reviewQuestion.test(message)) return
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
  const allergyHold='Because of the allergy on your profile, I’ve paused recommendations and ordering: menu tags can’t confirm every ingredient or kitchen cross-contact.'+availableActions
  if (state.historyProfileVersion!==opts.profileVersion) {
    state.history=[]
    state.historyProfileVersion=opts.profileVersion
  }
  const message=normalizeLexicon(input)
  const legacySwap=state.swap!==undefined
  // A single available menu item must not turn a request for an alternative into an add.
  const wording=message.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ')
    .replace(/[.!?]+$/,'').replace(/^please,? /,'').replace(/,? please$/,'')
  const swapRequest=/\b(?:swap|replace)\b|^(?:something )?(?:less spicy|milder)$/.test(wording)
  if (legacySwap || swapRequest) clearChoices()
  const yes=approvalWords.test(message)
  const stop=stopWords.test(message)
  const reviewAll=state.reviewAll
  const previousAmount=state.limits.amount
  const fresh=isNewChat(message)
  if (fresh) Object.assign(state,newConversation(),
    {tastes:state.tastes,useHistory:state.useHistory,recentOrders:state.recentOrders,historyProfileVersion:opts.profileVersion})
  const resolvedQuery=fresh?undefined:rememberRestrictions(state,message)
  const quantityFor=state.quantityFor
  const correction=state.correctSet
  state.correctSet=undefined
  state.quantityFor=undefined
  const preference=preferenceTurn(message)
  if (!message) {state.swap=undefined;state.choices=[]}
  const prior=state.pending
  const previous=state.lastSnapshot
  state.pending=undefined // any interruption, failure, edit or unrelated message invalidates consent
  let touched=false
  let verifyEdit:((updated:Cart,restaurant:string|null)=>boolean)|undefined
  let cartRead=false
  let modelTurn=false
  let action='review'
  const say=(text:string)=>emit({type:'text',text})
  const clarify=(slot:keyof typeof questions)=>say(questions[slot])
  function clearChoices() {
    state.choices=[]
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
      // R32: an acknowledged allergy list may continue only if it is exactly the list this turn started with.
      const sameAcknowledged=restrictions.allergen_tags_acknowledged===true&&!!saved?.acknowledged&&
        JSON.stringify(restrictions.allergens)===JSON.stringify(saved.allergens)
      if (restrictions.unrecognized_allergens.length || (restrictions.allergens.length && !sameAcknowledged))
        throw new AllergyChanged()
    }
    return r.data as T
  }
  let saved:Cart['restrictions']['saved']|undefined
  async function current() {
    const raw=await read<CartView>('view_cart')
    const l=state.limits
    const r=raw?.active_restrictions
    coverAllergens(l,{allergens:Array.isArray(r?.allergens)?r.allergens:[],
      acknowledged:r?.allergen_tags_acknowledged===true&&Array.isArray(r.unrecognized_allergens)&&!r.unrecognized_allergens.length})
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
    const snapshot=JSON.stringify([opts.profileVersion,cart.version,cart.items,cart.total,cart.budget,raw.restaurant_id,raw.delivery_address])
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
  // R32: with tag-based ordering acknowledged, a dish is allowed only if its tags list none of the saved allergens
  // (the server applies the same rule). This never establishes that a dish is free of an allergen.
  const allowed=(dish:DishView)=>dishId(dish.id)&&eligible(dish,state.limits)&&!!saved&&
    !saved.unknown&&(!saved.allergens.length||saved.acknowledged)&&
    eligible(dish,{hold:false,diets:new Set([saved.diet]),allergens:new Set()})&&
    !dish.allergens.some(a=>saved!.allergens.includes(a))
  const onTime=(dish:DishView)=>state.limits.etaMinutes===undefined ||
    (nonnegative(dish.eta_minutes)&&dish.eta_minutes<=state.limits.etaMinutes)
  function ranked(dishes:{d:DishView,r:string}[]) {
    const eligibleRows=dishes.filter(({d,r})=>restaurantId(r)&&allowed(d)&&onTime(d)&&
        d.price<=(state.limits.cap??Infinity))
      .map(({d,r})=>({id:d.id,restaurant:r,name:d.name,price:d.price,spice:d.spice_level,
        veg:d.veg_type,allergens:[...d.allergens],eta:d.eta_minutes}))
    return rank(state.tastes,eligibleRows)
  }
  function choices(dishes:{d:DishView,r:string}[]) {
    state.choices=ranked(dishes).slice(0,8)
    emit({type:'choices',choices:structuredClone(state.choices)})
  }
  try {
    const {raw,cart,snapshot}=await current()
    if (fresh) return say(newChatText)
    const l=state.limits
    const allergy=pausesForAllergy(cart.restrictions.saved,l)
    // R32: an acknowledged saved list; every reply that shows dishes or a preview repeats the tag limit.
    const tagged=cart.restrictions.saved.acknowledged&&!allergy
    const tagLimit=tagged?' I left out dishes whose menu tags list '+cart.restrictions.saved.allergens.join(', ')+
      '. Tags can be incomplete and don’t cover kitchen cross-contact, so check with the restaurant if it matters.':''
    const profileTip=!cart.restrictions.saved.unknown&&cart.restrictions.saved.allergens.length>0&&
      !cart.restrictions.saved.acknowledged&&!l.allergens.size
      ?' To order anyway, tick “Order using menu allergen tags” in your delivery profile. Genie will then offer only dishes whose tags don’t list your allergens.':''
    // A pending food clarification alone is not a declared restriction.
    const chatHold=l.hold && !l.foodQuery
    const scope=l.allergens.size>0 || chatHold ? chatScope : ''
    const allergyNotice=allergyHold+profileTip+scope
    const hold=chatHold
      ? 'I’ve paused ordering in this chat. I can’t check that requirement against the menu, so it’s not applied as a dietary filter, and I won’t guess.'+availableActions+scope
      : 'I’ve paused ordering because I can’t check this request against your restrictions.'+
        (scope ? availableActions+scope : ' Review your delivery profile. You can still remove items.')
    if (!message) {
      if (allergy) return say(allergyNotice)
      if (chatHold) return say(hold)
      if (model && l.foodQuery && !l.amount) return say(foodQuestion)
      return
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
      return say('Stopped. I made no changes.')
    }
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
      return say(cart.items.length===1?'To remove this dish, reply “remove '+cart.items[0].dish_id+'”.':
        'Which dish should I remove? Reply “remove” followed by its dish ID.')
    }
    if (!resolvedQuery && foodOnly(message)) {
      clearChoices()
      return say(l.hold || cart.restrictions.saved.unknown ? hold :
        'There is no pending dish search. I kept your restrictions and cleared any approval.')
    }
    if (((l.hold && !l.foodQuery) || cart.restrictions.saved.unknown) &&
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
    const withinTime=(eta:number|null)=>l.etaMinutes===undefined || (nonnegative(eta)&&eta<=l.etaMinutes)
    async function canOrder(){
      if (!cart.items.length || cart.blocked || l.hold || l.amount || cart.total>(l.cap??Infinity) || !raw.restaurant_id) return false
      if (!withinTime(raw.eta_minutes)) return false
      if (allergy) return false
      if (!l.diets.size) return true
      const dishes=await menu(raw.restaurant_id)
      return cart.items.every(i=>dishes.some(d=>d.id===i.dish_id && allowed(d)))
    }
    if (yes) {
      action='approval'
      if (!prior || !tools.checkout) return say(expired)
      if (prior.kind==='cancel') {
        touched=true
        const result=await read<{status:string,order_id:string}>('cancel_order',{order_id:prior.order})
        if (result.status!=='CANCELLED'||result.order_id!==prior.order) throw Error()
        state.recentOrders=state.recentOrders.filter(id=>id!==prior.order)
        return say('Order cancelled.')
      }
      if (snapshot!==prior.snapshot || !await canOrder() || now()>=prior.deadline) return say(expired)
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
    if (prior) say('Previous approval cleared.')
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
    const suggesting=preference?.kind==='suggest'
    const usual=preference?.kind==='usual'
    if (usual||suggesting) {
      clearChoices()
      action='suggest'
      const t=state.tastes
      if (usual&&!state.useHistory) return say('Order history is off. Say “use order history” to remember up to five future orders for suggestions in this chat. What would you like today?')
      if (state.useHistory && (usual || (!t.like&&!t.spice&&state.recentOrders.length>=2))) {
        const top=tools.checkout&&state.recentOrders.length>=2?
          await frequent(state.recentOrders,id=>read<OrderView>('track_order',{order_id:id})):undefined
        if (top) {
          const dishes=await menu(top.restaurant)
          const available=ranked(dishes.map(d=>({d,r:top.restaurant})))
          const match=available.find(c=>c.id===top.id)
          if (match && dishes.filter(d=>d.id===top.id).length===1 && fitsTaste(t,match,available) &&
              (!raw.restaurant_id||raw.restaurant_id===top.restaurant) && cart.total+match.price<=(l.cap??Infinity)) {
            choices(dishes.filter(d=>d.id===top.id).map(d=>({d,r:top.restaurant})))
            return say('Looking at your last '+state.recentOrders.length+' orders, '+top.id+' appeared most often ('+top.count+' orders). To choose it, reply “add '+top.id+'”.')
          }
          if (usual) return say('I can’t recommend your usual with the current menu, cart or preferences. What would you like instead?')
        }
        if (usual) return say('I don’t have a clear repeat choice from your recent orders yet. What would you like to try?')
      }
    }
    if (!l.hold && !cart.restrictions.saved.unknown && !resolvedQuery) {
      const conflict=requestedConflict(message,cart)
      if (conflict && !exitTurn) {
        clearChoices()
        return say('That request conflicts with your '+(conflict==='diet'?'diet':conflict+' restriction')+'. Which alternative would you like to look for?')
      }
      if (/^(?:something|anything)(?: nice| good)?[.!?]?$/i.test(message)) {
        clearChoices()
        return clarify('dish')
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
    // R31: exact one-click commands from the UI. They only pick the dish and count; every check below still runs.
    const direct=/^add 1 (D\d{4})$/i.exec(message)
    const step=/^set (D\d{4}) to ([1-9]|[1-4]\d|50)$/i.exec(message)
    const local:Proposal|undefined=paused?heldCommand(message):
      direct&&state.choices.some(c=>c.id===direct[1].toUpperCase())?{tool:'add_to_cart',mode:'add',quantity:1,dish_id:direct[1].toUpperCase()}:
      step&&cart.items.some(i=>i.dish_id===step[1].toUpperCase())?{tool:'add_to_cart',mode:'set',quantity:Number(step[2]),dish_id:step[1].toUpperCase()}:
      corrected?{tool:'add_to_cart',mode:'set',quantity:corrected.quantity,dish_id:corrected.id}:
      reviewWords.test(message)?{tool:'preview_order'}:
      suggesting?{tool:'search_restaurants',args:state.tastes.like&&!state.tastes.also?.length?{query:state.tastes.like}:{}}:
      resolvedQuery?{tool:'search_restaurants',args:{query:resolvedQuery}}:undefined
    if (paused && !local) return say(hold.includes('start new chat')?hold:hold+' You can say “remove the paneer one”, “show my cart”, “track my order” or “start new chat”.')
    const p=local??await model.decide({
      message,history:structuredClone(state.history),
      cart:cart.items.map(i=>({id:i.dish_id,quantity:i.quantity,price:i.unit_price})),
      choices:state.choices.map(({id,restaurant,price,spice})=>({id,restaurant,price,spice})),
    },signal).catch((e:unknown)=>{
      if (!signal.aborted&&checkoutWords.test(message)) return {tool:'preview_order'} as Proposal
      throw e
    })
    signal.throwIfAborted()
    if (!p || typeof p!=='object') return clarify('request')
    modelTurn=!local
    if (swapRequest && p.tool!=='swap_milder') return say(swapUnavailable)
    if (comparison) {
      if (p.tool==='clarify'||p.tool==='view_cart') return describeChoice()
      if (p.tool!=='add_to_cart'||p.mode!=='add'||
          (p.dish_id!==undefined && p.dish_id!==comparison.winner?.id)) return clarify('dish')
    }
    const removal=p.tool==='add_to_cart' && p.mode==='set' && p.quantity===0
    if (!removal && paused && p.tool!=='view_cart' &&
        p.tool!=='track_order' && p.tool!=='request_cancel') return say(hold)
    if (p.tool==='clarify') {
      if (p.slot==='quantity'&&/^add /i.test(message)) {
        state.quantityFor=literalSelection(message,state.choices,{tool:'add_to_cart',mode:'add',quantity:1})
      }
      return clarify(Object.hasOwn(questions,p.slot)?p.slot:'request')
    }
    if (p.tool==='view_cart') return say(cart.items.length?'Your cart totals '+rupees(cart.total)+'.':'Your cart is empty.')
    if (p.tool==='track_order'||p.tool==='request_cancel') {
      if (!tools.checkout) return say(unavailable)
      const order=p.order_id??state.lastOrder
      if (!validId(order) || (order!==state.lastOrder&&!message.includes(order))) return say('What is your order ID?')
      const tracked=await read<{status:string,order_id:string,cancellable:boolean}>('track_order',{order_id:order})
      if (tracked.order_id!==order) throw Error()
      if (p.tool==='track_order'||!tracked.cancellable) return say('Order '+order+' is '+tracked.status+'.')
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
        l.cap=Math.min(l.cap??Infinity,p.max_total)
        if (cart.restrictions.chat.cap!==l.cap) {
          clearChoices()
          emit({type:'cart',cart:{...cart,blocked:cart.blocked||cart.total>l.cap,
            restrictions:{...cart.restrictions,chat:{...cart.restrictions.chat,cap:l.cap}}}})
        }
      }
      if (!cart.items.length) return say('Your cart is empty.')
      if (cart.total>(l.cap??Infinity)) return say('Your cart is above the spending limit. Reduce it before checkout.')
      if (!withinTime(raw.eta_minutes)) return say('I can’t confirm delivery within your time limit. Please choose a faster option.')
      if (!await canOrder()) return say(hold)
      // Preexisting partial carts are indistinguishable from deliberate multi-line carts.
      // Require a fresh choice derived from server state.
      // This authorizes only a preview. Placement still requires its own explicit yes.
      if (cart.items.length>1 && !reviewWords.test(message)) {
        clearChoices()
        state.reviewAll=snapshot
        const list=cart.items.map(i=>i.quantity+' × '+i.dish_id).join(', ')
        return say('Your cart contains '+list+' for '+rupees(cart.total)+'. If a swap stopped, remove the unwanted item by ID (for example, “remove '+
          cart.items[0].dish_id+'”). To keep every item, reply “preview all items”.')
      }
      const preview=await read<{confirmation_id:string,expires_at:string,items:Cart['items'],total:number,
        restaurant_id:string,budget:number,delivery_address:{label:string},eta_minutes:number,
        max_total:number|null,above_2000:boolean,over_budget:boolean,reconfirmation_reasons:string[]}>('preview_order',l.cap===undefined?{}:{max_total:l.cap})
      const deadline=Date.parse(preview.expires_at)
      const reasons=[...(cart.total>2000?['ABOVE_2000']:[]),...(cart.total>cart.budget?['OVER_BUDGET']:[])]
      if (!validId(preview.confirmation_id)||!Number.isFinite(deadline)||now()>=deadline||
          preview.total!==cart.total||preview.restaurant_id!==raw.restaurant_id||preview.budget!==cart.budget||
          preview.above_2000!==(cart.total>2000)||preview.over_budget!==(cart.total>cart.budget)||
          preview.max_total!==(l.cap??null)||!nonnegative(preview.eta_minutes)||!withinTime(preview.eta_minutes)||
          !preview.delivery_address?.label||preview.delivery_address.label!==raw.delivery_address?.label||
          JSON.stringify(lines(preview.items))!==JSON.stringify(cart.items)||
          JSON.stringify(preview.reconfirmation_reasons)!==JSON.stringify(reasons)) return say(expired)
      const summary={items:cart.items,total:cart.total,eta:preview.eta_minutes,address:preview.delivery_address.label,
        expires:preview.expires_at,reasons}
      state.pending={kind:'place',confirmation:preview.confirmation_id,snapshot,preview:summary,deadline}
      action='preview'
      emit({type:'preview',summary,again:false})
      return say(tagged?'None of these dishes’ menu tags list '+cart.restrictions.saved.allergens.join(', ')+
        ', but tags can be incomplete and don’t cover kitchen cross-contact. '+ask:ask)
    }
    if (p.tool==='search_restaurants'||p.tool==='get_menu') {
      clearChoices()
      state.listedQuantity=discoveryQuantity(message)
      if (p.tool==='search_restaurants') {
        const args={...p.args}
        if (l.cap!==undefined) args.max_price=Math.min(args.max_price??Infinity,l.cap)
        if (l.etaMinutes!==undefined) args.max_eta_minutes=Math.min(args.max_eta_minutes??Infinity,l.etaMinutes)
        const show=(data:SearchRestaurantsOutput)=>choices(data.restaurants.filter(r=>r.is_open&&(!suggesting||!raw.restaurant_id||r.id===raw.restaurant_id))
          .flatMap(r=>r.top_dishes.filter(d=>!suggesting||cart.total+d.price<=(l.cap??Infinity)).map(d=>({d,r:r.id}))))
        show(await read<SearchRestaurantsOutput>(p.tool,args))
        // R29: if only soft preferences (spice, rating, cuisine) emptied the results, search once more without them
        // and say so. Hard limits (price cap, delivery time, diet, allergens, query words) are never relaxed, and
        // every option is still checked by the server and by allowed().
        const soft=(['min_spice','min_rating','cuisine'] as const).filter(k=>args[k]!==undefined)
        if (!state.choices.length&&soft.length&&!suggesting) {
          const relaxed={...args}
          for (const k of soft) delete relaxed[k]
          show(await read<SearchRestaurantsOutput>(p.tool,relaxed))
          if (state.choices.length) {
            action=p.tool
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
            .some(r=>r.is_open&&r.top_dishes.some(d=>allowed(d)))
          const broad={...args}
          delete broad.query
          for (const k of soft) delete broad[k]
          const sweet=dessertWords.test(String(args.query))
          if (sweet) show(await read<SearchRestaurantsOutput>(p.tool,{...broad,cuisine:'Desserts'}))
          const desserts=state.choices.length>0
          if (!desserts) show(await read<SearchRestaurantsOutput>(p.tool,broad))
          const fits=[...(cart.restrictions.saved.diet!=='nonveg'||l.diets.size?['diet']:[]),...(tagged?['allergen tags']:[])]
          const missing=inMenu
            ? asked(args.query)+' is on the menu, but not within your '+limitWords.join(' and ')+' limit'+(limitWords.length>1?'s':'')+', so I can’t order it.'
            : asked(args.query)+' isn’t on any open menu near you'+(fits.length?' that fits your '+fits.join(' and '):'')+', so I can’t order it.'
          if (state.choices.length) {
            action=p.tool
            return say(missing+(desserts?' Here are desserts':' These are different dishes')+
              ' that still meet your price, time and diet limits. Tap Add on one, or ask for something else.'+
              (resolvedQuery?' No new dietary restriction was applied or saved by this reply.':'')+tagLimit)
          }
          action=p.tool
          return say(missing+' Nothing else fits your current limits'+(l.cap!==undefined?' (up to '+rupees(l.cap)+')':'')+
            ' either. Try a different dish'+(l.cap!==undefined?' or a higher budget':'')+'.')
        }
      } else choices((await menu(p.restaurant_id)).map(d=>({d,r:p.restaurant_id})))
      action=p.tool
      if (!state.choices.length) return say('No matching dishes found'+(l.cap!==undefined?' up to '+rupees(l.cap):'')+'. Try a different dish'+(l.cap!==undefined?' or a higher budget':'')+'.')
      if (resolvedQuery) return say('Here is what matches '+asked(resolvedQuery)+'. No new dietary restriction was applied or saved by this reply.'+tagLimit+' Which dish would you like?')
      if (suggesting && state.tastes.spice) return say('I put '+(state.tastes.spice==='mild'?'milder':'spicier')+' options first using the menu’s spice levels.'+tagLimit+' Which dish would you like?')
      return say((tagLimit?tagLimit.trim()+' ':'')+'Which dish would you like?')
    }
    const rows=cart.items.map(i=>({id:i.dish_id,name:i.name}))
    if (p.tool==='swap_milder') {
      clearChoices()
      const source=literalSelection(message,rows,p)
      if (!source||!raw.restaurant_id) return clarify('dish')
      const dishes=await menu(raw.restaurant_id)
      const from=dishes.find(d=>d.id===source)
      if (!from) throw new Refused()
      // A versioned edit still only changes one line. Do not
      // issue either write or leave actionable choices for an ambiguous follow-up.
      const alternatives=ranked(dishes.filter(d=>d.spice_level<from.spice_level&&!rows.some(i=>i.id===d.id))
        .sort((a,b)=>b.spice_level-a.spice_level).map(d=>({d,r:raw.restaurant_id!})))
      action='swap_milder'
      const list=alternatives.slice(0,3).map(d=>d.id+' ('+rupees(d.price)+', spice '+d.spice+'/5)').join(', ')
      return say((list?'Milder options for '+source+' include '+list+'. ':'I found no eligible milder replacement. ')+swapUnavailable)
    }
    if (p.tool!=='add_to_cart'||!nonnegative(p.quantity)||p.quantity>50||!['set','add'].includes(p.mode)||
        (!p.quantity&&!removal)) return clarify('request')
    const answer=quantityFor?portions(message):undefined
    if (answer && (p.mode!=='add'||(p.dish_id!==undefined&&p.dish_id!==quantityFor))) return clarify('dish')
    const edited=removal?canonicalRemoval(message)??message:message
    const target=answer?quantityFor:comparison?.winner?.id??
      literalSelection(edited,p.mode==='set'?rows:state.choices,p)
    if (!target||!dishId(target)) return clarify('dish')
    const requested=answer??editQuantity(edited,p.mode,state.listedQuantity)
    if (p.quantity!==requested) {
      if (p.mode==='set') {
        if (!requested||rows.length!==1) return clarify('quantity')
        state.correctSet={id:target,quantity:requested}
        return say('You asked for '+requested+' portion'+(requested===1?'':'s')+' of '+target+
          ' but I got a conflicting count of '+p.quantity+'. Nothing changed. To set the quantity, reply “make it '+requested+'”.')
      }
      state.quantityFor=target
      return say('How many portions of '+target+' would you like to add?')
    }
    const quantity=p.quantity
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
      const total=cart.total+quantity*dish.price-(p.mode==='set'?prev?.line_total??0:0)
      if (total>(l.cap??Infinity)) return say('That change exceeds the spending limit you set'+(l.cap!==undefined?' ('+rupees(l.cap)+')':'')+', so I left your cart as it is. Try a smaller quantity or raise the limit.')
      expectedRestaurant=restaurant
      expected.set(target,{quantity:quantity+(p.mode==='add'?prev?.quantity??0:0),price:dish.price})
    }
    action=p.mode
    touched=true
    // Pin the trusted turn snapshot even for adds. Never take a model version
    // or fetch a newer one to replay the user's earlier instruction.
    const result=await call('add_to_cart',{dish_id:target,quantity,mode:p.mode,expected_version:cart.version})
    if (result.isError && (result.data as {error?:{code?:unknown}}|null)?.error?.code==='CART_CONFLICT') {
      modelTurn=false
      return say('Your cart changed. I did not apply this edit. Review the latest cart and tell me what you want to change.')
    }
    if (result.isError || !result.data || typeof result.data!=='object') throw new Refused()
    // A later writer may still change the cart after commit. Verify before reporting success.
    verifyEdit=(updated,restaurant)=>updated.version===cart.version+1 && restaurant===expectedRestaurant &&
      updated.items.length===expected.size && new Set(updated.items.map(i=>i.dish_id)).size===expected.size &&
      updated.items.every(i=>{
        const line=expected.get(i.dish_id)
        return line?.quantity===i.quantity && line.price===i.unit_price
      })
  } catch (e) {
    modelTurn=false
    state.pending=undefined
    if (e instanceof AllergyChanged) {
      clearChoices()
      state.history=[]
      say(allergyHold)
      return emit({type:'cart',cart:null})
    }
    say(touched?uncertain:e instanceof Refused?'That request was declined by the ordering service. Review your cart and restrictions, or say “show my cart”.':'Genie couldn’t complete that step, and nothing was placed. Tap Refresh or say “show my cart”, then try again, for example “checkout” or “veg biryani under 300”.')
    if (!cartRead) emit({type:'cart',cart:null})
  } finally {
    if (touched) {
      clearChoices()
      try {
        const updated=await current()
        if (verifyEdit) say(verifyEdit(updated.cart,updated.raw.restaurant_id)?'Check the updated cart.':uncertain)
      } catch { state.pending=undefined;emit({type:'cart',cart:null});say('Cart unavailable. Refresh before continuing.') }
    }
    // Never turn a local clarification, refusal, approval or failed read into a later disclosure.
    if (modelTurn && !signal.aborted && saved && !pausesForAllergy(saved,state.limits))
      state.history=[...state.history.slice(-9),{message,action}]
  }
}
