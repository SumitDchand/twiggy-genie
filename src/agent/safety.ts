import {normalizeAllergens} from '../domain/profile.ts'
import {ALLERGENS,DIET_ALLOWS,VEG_TYPES} from '../domain/types.ts'
import type {Allergen, Diet, DishView, CartView} from '../domain/types.ts'
import type {Cart,Line} from './contract.ts'
import {preferenceTurn} from './preferences.ts'

export type Limits = {
  allergens:Set<Allergen>,diets:Set<Diet>,hold:boolean,cap?:number,etaMinutes?:number,
  // Only a simple, ambiguous food search has a recovery prompt. A hard hold has no query.
  foodQuery?:string
  // Separate from an allergy hold. A unit reply can resolve only this number.
  amount?:string
  // R32: chat-stated allergens that the saved, acknowledged profile already lists. They are enforced by the
  // profile's tag rule; if the profile stops listing one, it moves back to allergens (see coverAllergens).
  covered?:Allergen[]
}

/** R32: move chat allergens covered by an acknowledged saved list out of the pausing set, and back when the
 *  saved list no longer covers them. Nothing is ever dropped: each allergen is in exactly one of the two. */
export function coverAllergens(l:Limits,saved:{allergens:readonly Allergen[],acknowledged:boolean}) {
  const covered=new Set(l.covered??[])
  for (const a of [...covered]) if (!saved.acknowledged || !saved.allergens.includes(a)) { covered.delete(a); l.allergens.add(a) }
  if (saved.acknowledged) for (const a of [...l.allergens]) if (saved.allergens.includes(a)) { l.allergens.delete(a); covered.add(a) }
  if (covered.size) l.covered=[...covered]
  else delete l.covered
}
export const limits=():Limits=>({allergens:new Set(),diets:new Set(),hold:false})

const ordinary=new Set((
  'a an the i am me my we our would like please want get for to of in on and with from this that it '+
  'show see list menu search find restaurants restaurant near nearby dishes dish options something food meal '+
  'dinner lunch breakfast snack spicy spice less milder mild swap replace instead one two three four five '+
  'first second third fourth fifth sixth seventh eighth last add set make portions portion remove change update quantity more another choose select take '+
  'which what option cheapest cheaper lowest price least expensive fastest quickest mildest spiciest most best or '+
  'check out cart view checkout preview place order track status cancel delivery total how much is cost '+
  'vegetarian veg jain eggetarian nonveg indian south north dessert desserts street chinese healthy seafood '+
  'light nice quick office house whatever they recommend chicken prawn prawns fish mutton fried '+
  'rice curry paneer butter masala dal biryani biryanis pizza dosa idli chaat roti '+
  // R31 (owner-approved): ordinary request words and catalogue dish words. None names an ingredient to avoid or a
  // health condition; avoidance phrasing ("no X", "without X", "X-free", "allergic to X") is still parsed separately.
  'only can you could will need give have some any also just now today tonight okay ok thanks thank proceed continue go ahead keep '+
  'items item good tasty popular top rated hungry cheap affordable people family friends party kids portion plates plate '+
  'combo large regular special salad vada puri fry grilled bowl millet khichdi sprouts tikka hyderabadi quinoa dum gulab jamun '+
  'rasmalai mysore rava upma manchurian bhaji bhel medu lemon chilli hakka noodles fruit custard chocolate brownie chettinad '+
  'sambar schezwan dabeli kathi roll kung pao pani jeera makhani kadai chole bhature aloo paratha rogan josh coastal pav fish thali'
).split(' '))
// R31: a small, versioned Hinglish and spelling lexicon. It rewrites only listed phrases into English the parser already
// handles; it never adds or removes a restriction on its own. Shared by the controller before parsing and the model.
export const LEXICON_VERSION=1
const lexicon:[RegExp,string][]=[
  [/\b(?:thoda kam|kam) (?:teekha|tikha|teekhi|spicy|mirch)\b|\bless (?:teekha|tikha|teekhi|mirch)\b|\bnot (?:too|very|so) spicy\b/g,'mild'],
  [/\b(?:zyada|jyada|bahut|extra) (?:teekha|tikha|teekhi|spicy)\b/g,'spicy'],
  [/\b(?:teekha|tikha|teekhi)\b/g,'spicy'],
  [/\bno (?:rush|hurry|worries|pressure)\b|\bjaldi nahi\b/g,' '],
  [/\bjaldi(?: se)?\b/g,'quick'],
  [/\b(?:pure veg|shuddh shakahari|shakahari)\b/g,'veg'],
  [/\b(?:non[- ]veg|maansahari|nonvegetarian)\b/g,'nonveg'],
  [/\bek plate\b/g,'one portion'],[/\bdo plates?\b/g,'two portions'],[/\bteen plates?\b/g,'three portions'],
  [/(\d+)\s*(?:rs|rupees?|₹)?\s*(?:ke andar|ke under|se kam)\b/g,'under $1'],
  [/(\d+)\s*(?:rs|rupees?|₹)?\s*tak\b/g,'up to $1'],
  [/\b(?:khana|khaana)\b/g,'food'],
  [/^mujhe (.+?) (?:chahiye|chahie|chaiye)$/,'i want $1'],
  [/^(.+?) (?:dikhao|dikha do)$/,'show $1'],
  [/\b(?:panir|paner)\b/g,'paneer'],[/\b(?:biriyani|biriani|briyani|biryanni)\b/g,'biryani'],
  [/\b(?:chiken|chikken|chicken)\b/g,'chicken'],[/\bdosai\b/g,'dosa'],
]
export function normalizeLexicon(text:string) {
  const trimmed=text.trim()
  let s=trimmed.normalize('NFKC').toLowerCase().replaceAll('’',"'").replace(/\s+/g,' ')
  const before=s
  for (const [pattern,replacement] of lexicon) s=s.replace(pattern,replacement)
  s=s.replace(/\s+/g,' ').replace(/ ([,.!?])/g,'$1').trim()
  // Unchanged text keeps its original casing (dish ids, order ids).
  return s===before?trimmed:s
}
const prohibition=/\b(?:(?:(?:can ?not|can't|don't|do not|must not|mustn't|shouldn't|should not|unable to|not able to)\s+(?:eat|have|tolerate|consume))|allergic to|allergy to|allergies:|sensitive to|intolerant to|stay away from|avoid|without|no)\s+(.+)$/u
const price=/\b(under|below|at most|up to|no more than|budget(?: of)?|max(?:imum)?)\s*[:=]?\s*(₹|rs\.?|inr)?\s*(\d+(?:,\d+)*(?:\.\d+)?)(?:\s*(rupees?|rs|inr)\b)?/g
const deliveryTime=/\b(arrives? in|within|in|under|below|up to|at most|no more than|max(?:imum)?)\s+(\d{1,4}(?:\.\d{1,4})?|an?)\s*[-‐‑–]?\s*(minutes?|mins?|m|hours?|hrs?|h)\b(?:\s+(?:and )?(\d{1,2})\s*(?:minutes?|mins?|m)\b)?/g
const dietClause=/(?:,|\.|\band\b)\s*(?:i am|i'm) (veg|vegetarian|jain|eggetarian)[.!?]*$/
// The only recoverable case is a short positive search, never a negative or dietary instruction.
const foodSearch=/^(?:please )?(?:(?:find|search for|get|show)(?: me)?|i (?:want|would like|like|prefer|love))(?: an?)? ([a-z]{2,24}(?: [a-z]{2,24}){0,2})[.!?]*$/
const eggDish=/\beggs? (?=(?:fried )?(?:rice|biryani|dosa|curry|roti|pizza|sandwich|noodles)\b)/
const risk=/allerg|epi-?pens?|epinephrine|adrenaline|asthma|medic|doctor|baby|infant|intoler|sensitiv|react|restrict|exclude|avoid|without|cannot|free|unsafe|harm|sick|anaphyla|peanut|nut|gluten|dairy|egg|shellfish|soy|vegan|kosher|halal|celiac|coeliac|\b(?:no|not|never|minus|except|skip|omit|hold|less|off|out)\b/
// These cues veto recovery as a dish name. They never establish a diagnosis,
// an ingredient match or a filter we can enforce from menu data.
const dietaryCue=/\b(?:diabet\w*|insulin|sodium|salt\w*|sugar\w*|carbs?|carbohydrates?|keto\w*|renal|kidneys?|pregnan\w*|lactose|fodmaps?|sat{1,2}vi[ck]|pesc[ae]tarian|heart|cholesterol|potassium|diet\w*|friendly|low|reduced|[a-z]+less)\b/
const canClarifyFood=(s:string)=>!risk.test(s)&&!dietaryCue.test(s)
// R31c (owner-approved narrowing): a plain request whose unfamiliar words read as a dish name ("i want to order a
// cake", "burger please") is searched as that dish, with a disclosure that no restriction was applied. Only request
// filler is trimmed from the ends; anything longer than three words, or any avoidance or health cue, still holds.
const leading=new Set('i im am want wanna would like to order a an the some me please get can could you show find search for have need give looking any let us we just'.split(' '))
const trailing=new Set('please now today tonight for me us my the family friends party kids people lunch dinner breakfast snack quick quickly delivered delivery'.split(' '))
const requestCue=/\b(?:want|wanna|order|get|show|find|search|craving|crave|please|give|need|looking for|would like|(?:can|could|may) i have|let me have)\b/
function dishPhrase(text:string) {
  const words=text.split(/[\s,.!?]+/).filter(Boolean)
  // A statement about oneself ("i carry an epipen") is not a request; only short phrases or explicit requests search.
  if (words.length>3 && !requestCue.test(text)) return
  while (words.length && leading.has(words[0])) words.shift()
  while (words.length && trailing.has(words.at(-1)!)) words.pop()
  return words.length>=1 && words.length<=3 && words.every(w=>/^[a-z]{2,24}$/.test(w)) ? words.join(' ') : undefined
}
const clean=(text:string)=>text.normalize('NFKC').toLowerCase().replaceAll('’',"'").replace(/\s+/g,' ').trim()
export const foodOnly=(text:string)=>/^food only[.!]?$/.test(clean(text))
function addDiet(l:Limits,name:string) {
  if (name==='veg'||name==='vegetarian') l.diets.add('veg')
  if (name==='jain'||name==='eggetarian') l.diets.add(name)
}
function addTags(l:Limits,phrase:string) {
  const terms=phrase.replace(/[.!?]+$/,'').replace(/\s+please$/,'').split(/,|\band\b|\bor\b/)
  const tags=normalizeAllergens(terms)
  for (const tag of tags?.allergens??[]) l.allergens.add(tag)
  return !!tags && tags.allergens.length>0 && !tags.unrecognized.length
}

// Returns only a resolved read-only search. No answer discards a diet, allergen, cap or hard hold.
export function restrict(l:Limits,text:string):string|undefined {
  let s=clean(text).replace(/\b(?:i'm|im)\b/g,'i am')
  if (/^make (?:it|that|this) (?:zero|six|seven|eight|nine|ten)[.!?]*$/.test(s)) return
  const unit=/^(hours?|hrs?|h|minutes?|mins?|m|rupees?|rs|inr)[.!]?$/.exec(s)
  if (l.amount && unit) {
    s=l.amount+' '+unit[1]
    l.amount=undefined
  }
  const preference=preferenceTurn(s)
  if (preference) {
    if (preference.kind==='historyOff') {
      if (!preference.rest) return
      s=preference.rest
    } else {
      if (preference.kind!=='statement') return
      for (const diet of preference.diets) l.diets.add(diet)
      if (!preference.exclusion) return
      s=preference.exclusion
    }
  }
  s=s.replace(/^i have (?:an? )?([a-z ]+) allerg(?:y|ies)[.!?]*$/,'i am allergic to $1')
  // Recheck an existing prompt before either kind of answer can release it.
  if (l.foodQuery && !canClarifyFood(l.foodQuery)) {
    l.foodQuery=undefined
    l.hold=true
  }
  const pending=l.foodQuery
  const hard=l.hold && !pending
  if (!pending && foodOnly(s)) return
  const answer=/^(?:avoid|without|no|(?:(?:i am|am) )?(?:allergic to|not able to eat|unable to eat)) (.+)$/.exec(s)
  if (pending && (foodOnly(s) || (answer && addTags(l,answer[1])))) {
    l.foodQuery=undefined
    l.hold=false
    return pending
  }
  let unsupported=false
  s=s.replace(deliveryTime,(_,kind:string,amount:string,unit:string,extra?:string)=>{
    if (extra && (!unit.startsWith('h')||amount.includes('.')||Number(extra)>=60)) {
      unsupported=true
      return ' '
    }
    const [whole,fraction='']=(amount.startsWith('a')?'1':amount).split('.')
    const duration=Number(whole+fraction)*(unit.startsWith('h')?60:1)/10**fraction.length+Number(extra??0)
    const minutes=kind==='under'||kind==='below'?Math.ceil(duration)-1:Math.floor(duration)
    if (minutes<0) unsupported=true
    else l.etaMinutes=Math.min(l.etaMinutes??Infinity,minutes)
    return ' '
  }).replace(price,(match:string,kind:string,prefix:string|undefined,value:string,suffix:string|undefined,offset:number,source:string)=>{
    // Do not turn a partially parsed duration or attached unknown unit into a sticky price.
    if (/^(?:[a-z]|\.\d|\s*[-‐‑–]|\s+(?:seconds?|secs?|min\w*|hr\w*|hour\w*|km|kilomet\w*|miles?|calories?|kcal)\b)/.test(source.slice(offset+match.length)) ||
        !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) {
      unsupported=true
      return ' '
    }
    if (!prefix && !suffix && !kind.startsWith('budget') && value.includes('.')) {
      const amount=kind+' '+value
      if (!/^\d{1,4}\.\d{1,4}$/.test(value)||(l.amount && l.amount!==amount)) unsupported=true
      else l.amount=amount
      return ' '
    }
    const amount=Number(value.replaceAll(',',''))
    const cap=['under','below'].includes(kind)?Math.ceil(amount)-1:Math.floor(amount)
    l.cap=Math.min(l.cap??Infinity,Number.isSafeInteger(cap)?cap:-1)
    return ' '
  }).trim()
  // Split only a complete diet declaration. A comma in "no peanuts, sesame" is still a list.
  s=s.replace(dietClause,(_,diet:string)=>{addDiet(l,diet);return ' '}).trim()
  const cue=prohibition.exec(s)
  if (cue) {
    if (!addTags(l,cue[1])) unsupported=true
    s=s.slice(0,cue.index)
  }
  s=s.replace(/\b(tree nuts?|[a-z_]+)[ -]free\b/g,(_,name:string)=>{
    if (!addTags(l,name)) unsupported=true
    return ' '
  })
  if (!/\bnot\b/.test(s)) for (const diet of s.match(/\b(?:jain|veg|vegetarian|eggetarian)\b/g)??[]) addDiet(l,diet)
  // Positive dish language is distinct from an avoidance. Process exclusions first.
  const remaining=s.replace(eggDish,'').trim()
  const tokens=remaining.split(/[\s,.!?]+/).filter(Boolean)
  const unknown=tokens.some(w=>!ordinary.has(w)&&!/^(?:d\d{4}|r\d{3}|\d{1,2}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(w))
  if (!hard && !unsupported && !cue && !pending && !l.allergens.size && unknown && canClarifyFood(s)) {
    const dish=dishPhrase(remaining)
    if (dish) return dish
  }
  if (hard || unsupported || unknown) {
    l.hold=true
    l.foodQuery=(!hard && !unsupported && !cue && !pending && canClarifyFood(s))
      ?foodSearch.exec(remaining)?.[1]:undefined
  }
}

// Positive requests can signal a conflict, never proof of eligibility. The server and menu
// checks still apply independently, including when no conflict is recognized in prose.
export function requestedConflict(message:string,cart:Cart) {
  const {saved,chat}=cart.restrictions
  const tags=new Set([...saved.allergens,...chat.allergens])
  const text=clean(message)
  if (tags.has('egg') && eggDish.test(text)) return 'egg'
  if (tags.has('shellfish') && /\b(?:prawns?|shrimp|lobster|crab)\b/.test(text)) return 'shellfish'
  const diets=[saved.diet,...chat.diets]
  if ((diets.some(d=>!DIET_ALLOWS[d].includes('nonveg')) &&
      /\b(?:chicken|prawns?|fish|mutton|nonveg)\b/.test(text)) ||
      (diets.some(d=>!DIET_ALLOWS[d].includes('egg')) && eggDish.test(text))) return 'diet'
}
export function eligible(d:DishView,l:Limits) {
  return !l.hold && !l.amount && !l.allergens.size && d.allowed===true && Array.isArray(d.allergens) &&
    VEG_TYPES.includes(d.veg_type) && d.allergens.every(a=>ALLERGENS.includes(a)) &&
    [...l.diets].every(diet=>DIET_ALLOWS[diet].includes(d.veg_type) && (diet!=='jain'||d.jain_friendly===true))
}
export function restrictedLine(i:CartView['items'][number],l:Limits) {
  return l.hold || l.allergens.size>0 || !VEG_TYPES.includes(i.veg_type)||!Array.isArray(i.allergens) ||
    i.allergens.some(a=>!ALLERGENS.includes(a)) ||
    [...l.diets].some(diet=>!DIET_ALLOWS[diet].includes(i.veg_type))
}
export const nonnegative=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>=0
export function lines(items:Line[]):Line[] {
  if (!Array.isArray(items)) throw Error()
  return items.map(({dish_id,name,quantity,unit_price,line_total})=>{
    if (typeof dish_id!=='string' || typeof name!=='string' || !nonnegative(quantity) || quantity<1 || quantity>50 ||
        !nonnegative(unit_price) || !nonnegative(line_total) || unit_price*quantity!==line_total) throw Error()
    return {dish_id,name,quantity,unit_price,line_total}
  })
}
/** Whether an allergy pauses recommendations and ordering: an unrecognised saved label, a saved allergy without the
 *  R32 tag-based ordering acknowledgement, or any allergy stated only in this chat (not saved, so not acknowledged). */
export function pausesForAllergy(saved:{unknown:boolean,allergens:readonly unknown[],acknowledged:boolean},l:Limits) {
  return saved.unknown || (saved.allergens.length>0 && !saved.acknowledged) || l.allergens.size>0
}
export function cartData(raw:CartView,l:Limits):Cart {
  const items=lines(raw.items)
  const profile=raw.active_restrictions
  if (!profile || !Object.hasOwn(DIET_ALLOWS,profile.diet) || !Array.isArray(profile.allergens) ||
      !profile.allergens.every(a=>ALLERGENS.includes(a)) || !Array.isArray(profile.unrecognized_allergens)) throw Error()
  if (!nonnegative(raw.version)||!nonnegative(raw.total)||!nonnegative(raw.budget)||
    items.reduce((s,i)=>s+i.line_total,0)!==raw.total || typeof raw.checkout_blocked!=='boolean') throw Error()
  const unknown=profile.unrecognized_allergens.length>0
  if (profile.allergen_tags_acknowledged!==undefined && profile.allergen_tags_acknowledged!==true) throw Error()
  // R32: honoured only when the server reports it for a recognised, non-empty list with nothing unrecognised.
  const acknowledged=profile.allergen_tags_acknowledged===true && profile.allergens.length>0 && !unknown
  const allergy=pausesForAllergy({unknown,allergens:profile.allergens,acknowledged},l)
  const blockedItems=raw.items.filter(i=>allergy||i.allowed!==true||restrictedLine(i,l)||
    (acknowledged&&(!Array.isArray(i.allergens)||i.allergens.some(a=>profile.allergens.includes(a))))).map(i=>i.dish_id)
  return {items,version:raw.version,total:raw.total,budget:raw.budget,
    restrictions:{
      saved:{diet:profile.diet,allergens:[...profile.allergens],unknown,acknowledged},
      chat:{diets:[...l.diets],allergens:[...l.allergens],unverified:l.hold||l.allergens.size>0,cap:l.cap??null,
        ...(l.foodQuery?{clarifyFood:l.foodQuery}:{}),
        ...(l.etaMinutes!==undefined?{etaMinutes:l.etaMinutes}:{})},
      blockedItems,
    },
    blocked:raw.checkout_blocked||allergy||l.hold||!!l.amount||raw.total>(l.cap??Infinity)||blockedItems.length>0}
}
