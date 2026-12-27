import {normalizeAllergens} from '../domain/profile.ts'
import {ALLERGENS,DIET_ALLOWS,VEG_TYPES} from '../domain/types.ts'
import type {Allergen, Diet, DishView, CartView} from '../domain/types.ts'
import type {Cart,Line} from './contract.ts'
import {preferenceTurn} from './preferences.ts'

export type Limits = {
  allergens:Set<Allergen>,diets:Set<Diet>,hold:boolean,cap?:number,etaMinutes?:number,
  // Only a simple, ambiguous food search has a recovery prompt. A hard hold has no query.
  foodQuery?:string
  // R34: a self-description with an unfamiliar word ("i am buddhist") that may imply foods to avoid. It is a question,
  // not a hold: only new food suggestions wait for the answer; cart, tracking and help keep working. "nothing to
  // avoid" resumes the original request, a recognised restriction is applied, and an unrecognised one holds.
  // asked counts repeats so the question escalates instead of repeating word for word.
  unclear?:{words:string,request:string,asked?:number}
  // Separate from an allergy hold. A unit reply can resolve only this number.
  amount?:string
  // R32/R46: chat-stated recognised allergens enforced by the menu-tag rule (code leaves out and blocks any dish whose
  // tags list one). They move back to allergens, which pauses, only while the saved profile has an unrecognised label.
  covered?:Allergen[]
}

/** R46 (D-17): recognised chat allergens follow the menu-tag rule, like saved ones, so they move out of the pausing
 *  set. While the saved profile has an unrecognised label everything pauses, so they move back. Nothing is ever
 *  dropped: each allergen is in exactly one of the two. */
export function coverAllergens(l:Limits,saved:{unknown:boolean}) {
  const covered=new Set(l.covered??[])
  if (saved.unknown) for (const a of [...covered]) { covered.delete(a); l.allergens.add(a) }
  else for (const a of [...l.allergens]) { l.allergens.delete(a); covered.add(a) }
  if (covered.size) l.covered=ALLERGENS.filter(a=>covered.has(a))
  else delete l.covered
}
/** R46: every allergen the menu-tag rule applies to in this chat (saved and chat-stated), in ALLERGENS order. */
export const tagBanned=(saved:{allergens:readonly Allergen[]},l:Limits)=>
  ALLERGENS.filter(a=>saved.allergens.includes(a)||(l.covered??[]).includes(a))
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
  'sambar schezwan dabeli kathi roll kung pao pani jeera makhani kadai chole bhature aloo paratha rogan josh coastal pav fish thali '+
  // R33: closed-class conversational words (greetings, auxiliaries, pronouns, question and availability words). None
  // can name an ingredient or a health condition, so a restriction still needs a content word or an avoidance cue.
  'hi hello hey namaste are is was were be been do does did doing has had there here where when who why whats what\'s '+
  'your yours us these those its it\'s at by about as so then than available availability serve serves serving offer offers '+
  'offering sell sells got tell know let lets let\'s eat eating starving craving options choices anything everything '+
  'suggest suggestion suggestions recommendation recommendations idea ideas kind kinds type types feel feeling help pick right open places place '+
  // R33: restaurant-name words from the catalogue (names are "Word Word N", twiggy_genie_v1/restaurants.json).
  'royal point corner junction sweet house cafe dragon express tiffin hub desi darbar kitchen urban green grill co tadka'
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
  // R34: Hinglish order management and browsing. Each maps to an English command the controller already handles.
  [/^(?:mera |hamara )?order (?:kahan|kaha|kidhar|kab tak) (?:hai|pahunchega|aayega)\??$/,'where is my order'],
  [/^(?:maine )?(?:last time|pichli baar) kya (?:order kiya|manga(?:ya)?)(?: tha)?\??$/,'what did i order last'],
  [/^budget (\d[\d,]*) (?:kar do|karo|kar dijiye)$/,'set my budget to $1'],
  [/^(?:isko |ise )?(do|teen|char|paanch) kar do$/,'make it $1'],
  [/\bmake it do\b/g,'make it two'],[/\bmake it teen\b/g,'make it three'],[/\bmake it char\b/g,'make it four'],[/\bmake it paanch\b/g,'make it five'],
  [/^(?:menu|kya kya hai|kya milega)(?: dikhao| batao)?\??$/,'show me the menu'],
  [/\b(?:sasta|sasti|saste)\b/g,'cheap'],
  // R35: "low price/cost/budget" is about money, not diet ("low" alone stays a dietary cue: low sugar, low sodium).
  [/\blow[- ](?:price[ds]?|cost|budget)\b/g,'cheap'],
  [/\bkuch\b/g,'something'],
  // R34: Hinglish negation becomes the English avoidance the parser already handles ("pyaaz nahi chahiye" → "no pyaaz",
  // "bina pyaaz" → "without pyaaz"), so it holds or records an allergen exactly as "no onion" would. Never the reverse.
  [/^(?:(?:mujhe|hume|humein|hamein|mere liye) )?(.+?) (?:nahi|nahin|nai|mat) (?:chahiye|chahie|chaiye|daalna|dalna|daalo|dalo|dalna)\b(.*)$/,'no $1$2'],
  [/\b(?:bina|bagair|baghair) ([a-z]+)/g,'without $1'],
  // A trailing qualifier after "chahiye" ("mujhe paneer chahiye 300 ke andar" → "… under 300") stays with the request.
  [/^mujhe (.+?) (?:chahiye|chahie|chaiye)((?: [a-z0-9₹].*)?)$/,'i want $1$2'],
  [/^(.+?) (?:chahiye|chahie|chaiye)$/,'i want $1'],
  [/\b(?:chahiye|chahie|chaiye)\b/g,'want'],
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
// R34: words that can carry a dietary, allergy or health meaning. Together with an unrecognised word they mean genuine
// dietary uncertainty (a hold). Ordinary conversation words ("no", "not", "less", "out", "off", "hold") are no longer
// cues on their own: "check out", "less spicy" and "out for delivery" are not restrictions. Avoidance phrasing ("no X",
// "without X", "X-free", "allergic to X") is still parsed by the prohibition rules, which hold on anything unrecognised.
const risk=/\b(?:allerg\w*|epi-?pens?|epinephrine|adrenaline|asthma\w*|medic\w*|doctors?|bab(?:y|ies)|infants?|toddlers?|intoler\w*|sensitiv\w*|reacts?|reaction\w*|restrict\w*|exclud\w*|avoid\w*|without|cannot|unsafe|harm\w*|sick|ill|unwell|anaphyla\w*|hives|rash\w*|swell\w*|vomit\w*|peanuts?|nuts?|gluten|dairy|eggs?|shellfish|soy|soya|sesame|vegan|kosher|halal|celiac|coeliac|minus|except|skip|omit|free)\b/
// These cues veto recovery as a dish name. They never establish a diagnosis,
// an ingredient match or a filter we can enforce from menu data.
const dietaryCue=/\b(?:diabet\w*|insulin|sodium|salt\w*|sugar\w*|carbs?|carbohydrates?|keto\w*|renal|kidneys?|pregnan\w*|lactose|fodmaps?|sat{1,2}vi[ck]|pesc[ae]tarian|heart|cholesterol|potassium|diet\w*|friendly|low|reduced|paleo|(?!(?:un|regard|neverthe|bone|use|end|care|home|wire)less\b)[a-z]+less)\b/
// R34: avoidance said structurally rather than with a cue word ("keep sumac out of my food", "hold the onions",
// "don't put garlic", "can't eat it", "less oil"). "less spicy/mild/hot" is a spice preference, not avoidance.
const avoidPhrase=/\b(?:keep|leave|hold) (?:the |any |all )?[a-z]+(?: [a-z]+){0,3} (?:out|off|away)\b|\bout of (?:my|the|our|his|her|their) (?:food|order|dish|dishes|meal|plate)\b|\bhold the\b|\b(?:don'?t|do not) (?:put|add|include|use|give)\b|\b(?:can'?t|cannot|do not|don'?t|never|not|shouldn'?t|mustn'?t) (?:eat|have|take|tolerate|digest|consume|touch)\b|\bnot (?:allowed|supposed|able|permitted)\b|\bstay away\b|\b(?:nahi|nahin|bina|bagair|baghair)\b|\bless (?!spic|hot\b|mild|heat)[a-z]+/
// Text in a script the parser does not read (for example Devanagari) could be anything, including an allergy: hold.
const unreadable=/[^\p{Script=Latin}\P{L}]/u
// Personal data typed into chat (an address, phone number, email or ID) is held, so it is not forwarded to a model.
const personal=/\b(?:i live|my (?:address|house|home|flat|apartment|phone|number|mobile|email|aadhaar|pan)|address is|flat|apartment|road|street|lane|sector|pin ?code|pincode|phone|mobile|e-?mail|aadhaar|pan card|password|otp|card number|cvv|upi)\b|@|\d{6,}/
const canClarifyFood=(s:string)=>!risk.test(s)&&!dietaryCue.test(s)&&!avoidPhrase.test(s)&&!unreadable.test(s)&&!personal.test(s)
// R34: a short self-description ("i am buddhist", "my mother is sattvic") whose unfamiliar word could imply foods to
// avoid. It gets a question (Limits.unclear), not a hold. Plain conversational states are not asked about.
const selfStatement=/^(?:i am|we are|we're|my [a-z]+ (?:is|are)|(?:he|she) is|they are) (?:a |an )?([a-z]{3,24})[.!?]*$|^(?:i|we|my [a-z]+) (?:follows?|observes?|keeps?|practi[cs]es?|only eats?|eats? only) (.+)$/
const chatter=new Set(('hurry rush home work back new here tired bored alone sad happy busy ready sure fine late early waiting sorry '+
  'confused lost broke done excited curious online outside inside travelling traveling driving studying working free').split(' '))
// R34: "no thanks", "no rush", "no problem" are not restrictions. Only these whole objects are ignored.
const chatterObject=/^(?:thanks?(?: you)?|thank you|problem|problems|worries|worry|need|more|way|rush|hurry|pressure|issue|issues|idea|changes?|wait|stress|matter|sorry|longer|(?:not )?that one|the (?:first|second|third|last|other) one|i meant? .{1,60})[.!?]*$/
/** R34: "raise my budget to ₹1000", "set the limit to 400", "my budget is 800". The chat spending limit becomes exactly
 *  that amount (raised or lowered by the user's own instruction); the saved profile budget is unchanged. */
const budgetCommand=/\b(?:(?:please )?(?:raise|increase|bump(?: up)?|set|change|update|make|lower|reduce|decrease|drop|put|move) (?:my |the |our |this )?(?:chat )?(?:budget|spending limit|spend limit|limit|max(?:imum)?(?: spend)?)(?: for (?:this|the) (?:chat|order|conversation))? (?:to|at|as)|my (?:budget|limit) is(?: now)?) ?(?:₹|rs\.? ?|inr ?)?(\d{1,3}(?:,\d{3})+|\d{1,7})(?: ?(?:rupees?|rs|inr))?\b/
export function budgetChange(text:string):{amount:number,rest:string}|undefined {
  const s=clean(text)
  const m=budgetCommand.exec(s)
  if (!m) return
  const amount=Number(m[1].replaceAll(',',''))
  if (!Number.isSafeInteger(amount)) return
  const rest=(s.slice(0,m.index)+' '+s.slice(m.index+m[0].length)).replace(/\s+/g,' ').trim()
    .replace(/^(?:,|and|then|also|&)\s*/,'').replace(/\s*(?:,|and|then|also|&)$/,'').replace(/^(?:,|and|then|also|&)\s*/,'').trim()
  return {amount,rest:/^[.!?]*$/.test(rest)?'':rest}
}
// R31c (owner-approved narrowing): a plain request whose unfamiliar words read as a dish name ("i want to order a
// cake", "burger please") is searched as that dish, with a disclosure that no restriction was applied. Only request
// filler is trimmed from the ends; anything longer than three words, or any avoidance or health cue, still holds.
const leading=new Set('i im am want wanna would like to order a an the some me please get can could you show find search for have need give looking any let us we just'.split(' '))
const trailing=new Set('please now today tonight for me us my the family friends party kids people lunch dinner breakfast snack quick quickly delivered delivery'.split(' '))
const requestCue=/\b(?:want|wanna|order|get|show|find|search|craving|crave|please|give|need|looking for|would like|(?:can|could|may) i have|let me have)\b/
function dishPhrase(text:string) {
  // R34: order management and questions about orders are never dish names ("track none", "cancel that").
  if (/^(?:track|cancel|remove|where|status|order status)\b/.test(text)) return
  const words=text.split(/[\s,.!?]+/).filter(Boolean)
  // A statement about oneself ("i carry an epipen") is not a request; only short phrases or explicit requests search.
  if (words.length>3 && !requestCue.test(text)) return
  while (words.length && leading.has(words[0])) words.shift()
  while (words.length && trailing.has(words.at(-1)!)) words.pop()
  return words.length>=1 && words.length<=3 && words.every(w=>/^[a-z]{2,24}$/.test(w)) ? words.join(' ') : undefined
}
const clean=(text:string)=>text.normalize('NFKC').toLowerCase().replaceAll('’',"'").replace(/\s+/g,' ').trim()
export const foodOnly=(text:string)=>/^food only[.!]?$/.test(clean(text))
/** R33: an answer that adds no restriction. It can release only an unclear-word question, never a hard hold. */
export const nothingToAvoid=(text:string)=>/^(?:food only|nothing(?: to avoid)?|none|no restrictions?|no dietary (?:restrictions?|requirements?|needs?)|nothing,? just (?:food|browsing)|just (?:browsing|looking))[.!]?$/.test(clean(text))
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

// R54 (D-28): "without X" reads to the end of the message, so a delivery clause after it ("without peanuts, delivered
// within 45 minutes") used to land in the allergen list. The time limit itself is parsed (and removed) first; what is
// left is a blank item or pure delivery wording ("delivered", "that arrives"), which is dropped here. Anything else
// that is not a known allergen still holds ordering, exactly as before: "peanuts, delivered by tomorrow" holds.
const deliveryFiller=new Set('delivered delivery deliver it that which arrives arrive arriving to be get have please me'.split(' '))
export function avoidedTerms(phrase:string) {
  return phrase.replace(/[.!?]+$/,'').split(/,|\band\b|\bor\b/).map(term=>{
    const words=term.trim().split(/\s+/).filter(Boolean)
    while (words.length && deliveryFiller.has(words.at(-1)!)) words.pop()
    return words.join(' ')
  }).filter(Boolean).join(', ')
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
  const unclear=l.unclear
  // R34: an open question never implies a hold, so a hold is always genuine (or a pending food question).
  const hard=l.hold && !pending
  // Adds nothing, so it never releases a hard hold (that stays until a new chat).
  if (!pending && !unclear && nothingToAvoid(s)) return
  const answer=/^(?:avoid|without|no|(?:(?:i am|am) )?(?:allergic to|not able to eat|unable to eat)) (.+)$/.exec(s)
  if (pending && (foodOnly(s) || (answer && addTags(l,answer[1])))) {
    l.foodQuery=undefined
    l.hold=false
    return pending
  }
  if (unclear && (nothingToAvoid(s) || answer)) {
    l.unclear=undefined
    // A recognised ingredient becomes a chat allergen (that pause applies); anything unrecognised is a genuine hold.
    if (answer && !addTags(l,answer[1])) l.hold=true
    return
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
  const prohibited=prohibition.exec(s)
  // R34: "no thanks", "no rush", "no, the second one" are conversation, not avoidance.
  const cue=prohibited && !chatterObject.test(prohibited[1].trim()) ? prohibited : null
  if (prohibited && !cue) s=s.slice(0,prohibited.index)
  if (cue) {
    if (!addTags(l,avoidedTerms(cue[1]))) unsupported=true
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
  const unknownWords=tokens.filter(w=>!ordinary.has(w)&&!/^(?:d\d{4}|r\d{3}|\d{1,4}(?:\.\d)?|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(w))
  const unknown=unknownWords.length>0
  // R34: genuine dietary uncertainty needs a dietary, allergy or health signal (or an unparsed avoidance or limit).
  // An unfamiliar word on its own is not a restriction: the planner treats it as an intent question instead.
  // A track, cancel or remove command with extra unrecognised ids, lists or clauses is not guessed at (which order or
  // line?): hold, as before. "track none" is just a question for the order id.
  const genuine=!canClarifyFood(s)||(/^(?:track|cancel|remove)\b/.test(s)&&/\d|,|\b(?:or|and)\b/.test(s))
  const self=selfStatement.exec(remaining)
  if (!hard && !unsupported && !cue && !pending && !l.allergens.size && unknown && !genuine && !self) {
    const dish=dishPhrase(remaining)
    if (dish) return dish
  }
  if (hard || unsupported || (unknown && genuine)) {
    l.hold=true
    l.foodQuery=undefined
    l.unclear=undefined
    return
  }
  if (!unknown) return
  // With a chat allergen (ordering is already paused), a short unfamiliar dish request keeps its "food only" question.
  if (l.allergens.size && !cue && !pending) {
    const query=foodSearch.exec(remaining)?.[1]
    if (query) {
      l.hold=true
      l.foodQuery=query
    }
    return
  }
  // A self-description that may imply foods to avoid gets one focused question (not a hold).
  const described=self?.[1]??self?.[2]
  if (!unclear && described && !cue && described.split(' ').some(w=>!ordinary.has(w)&&!chatter.has(w))) {
    const words=unknownWords.filter(w=>/^[a-z]{2,24}$/.test(w)&&!chatter.has(w)).slice(0,3).join(' ')
    if (words) l.unclear={words,request:text.trim().slice(0,1000),asked:0}
  }
}
/** R34: unfamiliar words in a message, for the controller's clarification wording only (never a restriction). */
export function unfamiliarWords(text:string) {
  return clean(text).split(/[\s,.!?]+/).filter(w=>/^[a-z]{2,24}$/.test(w)&&!ordinary.has(w)&&!chatter.has(w)).slice(0,3)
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
/** Whether an allergy pauses recommendations and ordering. R46 (D-17): only an unrecognised saved label (and any chat
 *  allergen while one is saved, see coverAllergens). Recognised allergies follow the menu-tag rule instead. */
export function pausesForAllergy(saved:{unknown:boolean},l:Limits) {
  return saved.unknown || l.allergens.size>0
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
  // R32/R46: the saved "don't ask me in each chat" consent, honoured only for a recognised, non-empty list.
  const acknowledged=profile.allergen_tags_acknowledged===true && profile.allergens.length>0 && !unknown
  const allergy=pausesForAllergy({unknown},l)
  // R46: a line whose tags list a saved or chat-stated allergen is blocked (the server also blocks the saved ones).
  const banned=tagBanned(profile,l)
  const blockedItems=raw.items.filter(i=>allergy||i.allowed!==true||restrictedLine(i,l)||
    !Array.isArray(i.allergens)||i.allergens.some(a=>banned.includes(a))).map(i=>i.dish_id)
  const guestDiet=raw.items.filter(i=>i.guest_diet===true&&i.allowed===true).map(i=>i.dish_id)
  const chatAllergens=ALLERGENS.filter(a=>l.allergens.has(a)||((l.covered??[]).includes(a)&&!profile.allergens.includes(a)))
  return {items,version:raw.version,total:raw.total,budget:raw.budget,
    restrictions:{
      saved:{diet:profile.diet,allergens:[...profile.allergens],unknown,acknowledged},
      chat:{diets:[...l.diets],allergens:chatAllergens,unverified:l.hold||l.allergens.size>0,
        ...(l.foodQuery?{clarifyFood:l.foodQuery}:{}),
        ...(l.unclear?{clarifyRequest:true as const}:{}),
        ...(l.etaMinutes!==undefined?{etaMinutes:l.etaMinutes}:{})},
      blockedItems,
      ...(guestDiet.length?{guestDiet}:{}),
    },
    // R34: an open question (Limits.unclear) is not a restriction, but checkout still waits for the answer.
    blocked:raw.checkout_blocked||allergy||l.hold||!!l.amount||!!l.unclear||blockedItems.length>0}
}
