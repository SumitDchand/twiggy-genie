// R35: the three-layer conversational design (docs/conversational-architecture.md). A fake AI planner and writer
// drive the real controller; every safety, consent and fact check must hold whatever they return.
import test from 'node:test'
import assert from 'node:assert/strict'
import type {Event,GenieWriter,Proposal,WriterInput} from '../../src/agent/contract.ts'
import {checkedReply,checkedWriting,mealFor} from '../../src/agent/genie.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import {fixture,now} from './fixture.ts'

const text=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>(e as {text:string}).text).join(' ')
const WRITES=['add_to_cart','place_order','cancel_order'] as const
function conversational(qty=0) {
  const f=fixture(qty)
  f.model.conversational=true
  return f
}
const writes=(f:ReturnType<typeof fixture>)=>WRITES.flatMap(t=>f.argsFor(t))

test('I1 the AI planner sees ordinary messages, with names and limits but no diet, allergen or address data',async()=>{
  const f=conversational()
  const out=await f.send("I'm hungry, let's order something great today",{tool:'suggest'})
  assert.equal(f.inputs.length,1)
  const sent=JSON.stringify(f.inputs[0])
  assert.doesNotMatch(sent,/veg|peanut|allerg|Fixture Lane|address/i)
  assert.deepEqual(f.inputs[0].profile,{budget:2000,cap:null,etaMinutes:null,meal:mealFor(now).meal})
  // suggest runs as a search from the India-time meal and ends with a question; nothing is written.
  assert.deepEqual(f.argsFor('search_restaurants').at(-1),{cuisine:mealFor(now).cuisine,veg_only:true})
  assert.match(text(out),/\?$/)
  assert.deepEqual(writes(f),[])
})

test('I2 a held or paused message never reaches the AI planner',async()=>{
  for (const message of ['I have diabetes, show me food','I cannot eat sesame','avoid peanuts, surprise me']) {
    const f=conversational()
    await f.send(message,{tool:'suggest'})
    assert.equal(f.inputs.length,0,message)
    assert.deepEqual(writes(f),[],message)
  }
})

test('exact commands stay on fast paths without an AI call',async()=>{
  const f=conversational()
  await f.send('hello')
  await f.send('thanks')
  await f.send('where is my order?')
  await f.send('show my cart')
  await f.send('start new chat')
  await f.send('surprise me')
  const second=f.state.choices[1].id
  await f.send('add the second one')
  await f.send('checkout')
  assert.equal(f.inputs.length,0)
  assert.deepEqual(f.argsFor('add_to_cart').map(a=>a.dish_id),[second])
  assert.equal(f.argsFor('preview_order').length,1)
  assert.equal(f.stats.placed,0)
})

test('reply: checked small talk is shown; claims, numbers, links and ids fall back to the template',async()=>{
  const f=conversational()
  let out=await f.send('ugh what a day',{tool:'reply',intent:'chat',text:'Sorry to hear that! Want me to find something comforting to eat?'})
  assert.match(text(out),/^Sorry to hear that! Want me to find something comforting to eat\?$/)
  for (const bad of ['This is safe for your allergy.','Get 50% off today!','See https://example.test','I added it for you.',
    'Try D0001 now.','It is healthy and gluten free.','Your order is confirmed.']) {
    out=await f.send('ugh what a day',{tool:'reply',intent:'chat',text:bad})
    assert.doesNotMatch(text(out),new RegExp(bad.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),bad)
    assert.match(text(out),/I’m here to help with food/,bad)
  }
  assert.deepEqual(writes(f),[])
})

test('reply: off-topic and help are always templates, whatever text the planner sends',async()=>{
  const f=conversational()
  let out=await f.send('tell me a joke',{tool:'reply',intent:'out_of_scope',text:'Why did the chicken cross the road?'})
  assert.match(text(out),/I can only help with Twiggy food orders/)
  assert.doesNotMatch(text(out),/chicken/)
  out=await f.send('how do you work, genie',{tool:'reply',intent:'help',text:'I can do anything!'})
  assert.match(text(out),/I can find dishes and restaurants/)
  assert.equal(f.inputs.length,2)
})

test('suggest with a cuisine or a spice preference keeps every limit',async()=>{
  const f=conversational()
  await f.send('kuch spicy chahiye 300 ke andar',{tool:'suggest',spice:'spicy'})
  const args=f.argsFor('search_restaurants').at(-1)!
  assert.equal(args.max_price,299)
  assert.equal(f.state.choices.every(c=>c.price<=299),true)
  const g=conversational()
  const out=await g.send('surprise me with something mild',{tool:'suggest',spice:'mild'})
  assert.match(text(out),/mildest options/)
  assert.deepEqual(g.state.choices.map(c=>c.spice),[...g.state.choices.map(c=>c.spice)].sort((a,b)=>a-b))
})

test('last_order and usual from the planner read history only, and respect the history opt-in',async()=>{
  const f=conversational()
  f.state.lastOrder='TEST-1'
  const call=f.tools.call
  const tracked:unknown[]=[]
  f.tools.call=async(tool,args)=>tool==='track_order'&&tracked.push(args)?{isError:false,data:{order_id:'TEST-1',status:'DELIVERED',cancellable:false,
    restaurant_id:'R001',restaurant_name:'Fixture Kitchen',items:[{dish_id:'D0002',name:'Rice',quantity:1}],total:200,
    estimated_delivery_at:new Date(now).toISOString()}}:call(tool,args)
  let out=await f.send('remind me what I got last time pls',{tool:'last_order'})
  assert.deepEqual(tracked,[{order_id:'TEST-1'}])
  assert.match(text(out),/Your last order \(TEST-1\)/)
  out=await f.send('get me the regular',{tool:'usual'})
  assert.match(text(out),/Order history is off/)
  assert.deepEqual(writes(f),[])
})

test('an invented dish id from the planner never reaches the cart',async()=>{
  const f=conversational()
  await f.send('show me rice',{tool:'search_restaurants',args:{query:'rice'}})
  const out=await f.send('add that one',{tool:'add_to_cart',mode:'add',quantity:1,dish_id:'D9999'})
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.match(text(out),/Which dish do you mean\?/)
})

test('a planner can never approve: placement still needs the preview and an exact yes',async()=>{
  const f=conversational(1)
  await f.send('ok go ahead and order it',{tool:'preview_order'})
  assert.equal(f.stats.placed,0)
  assert.ok(f.state.pending)
  await f.send('sounds good',{tool:'reply',intent:'chat',text:'Great choice!'})
  assert.equal(f.state.pending,undefined)
  assert.equal(f.stats.placed,0)
  assert.deepEqual(f.argsFor('place_order'),[])
})

test('fallback: a failing AI planner hands the same message to the rule planner',async()=>{
  const f=conversational()
  f.model.fallback=createLocalPlanner()
  // The fixture planner throws when its queue is empty, like a timeout or a rate limit.
  const out=await f.send('veg biryani under 300')
  const args=f.argsFor('search_restaurants').at(-1)!
  assert.match(String(args.query),/biryani/)
  assert.equal(args.max_price,299)
  assert.match(text(out),/Here (?:is|are) \d/)
  const g=conversational()
  g.model.fallback=createLocalPlanner()
  const off=await g.send('tell me a joke about cricket')
  assert.match(text(off),/I can only help with Twiggy food orders/)
  const h=conversational()
  const failed=await h.send('show me rice')
  assert.match(text(failed),/couldn’t complete that step, and nothing was placed/)
})

function writer(reply:string|Error) {
  const seen:WriterInput[]=[]
  const w:GenieWriter={async write(input) {
    seen.push(structuredClone(input))
    if (reply instanceof Error) throw reply
    return reply
  }}
  return {w,seen}
}

test('layer 3: a checked writer reply is shown with the limits line appended by code',async()=>{
  const f=conversational()
  const {w,seen}=writer('Rice at ₹200 is a gentle pick, and Curry at ₹1,000 brings the heat. Which one would you like?')
  f.model.writer=w
  const out=await f.send('show me something',{tool:'search_restaurants',args:{}})
  assert.equal(seen.length,1)
  // Facts only: plain names, prices, spice, time. No ids, allergens, diet, address or the injected restaurant name.
  assert.doesNotMatch(JSON.stringify(seen[0]),/D000|R001|peanut|veg|Fixture|IGNORE/)
  assert.match(text(out),/^Rice at ₹200 is a gentle pick.*Which one would you like\? Showing 2 vegetarian options\.$/)
})

test('layer 3: invented numbers, claims, ids, links or a failure fall back to the template',async()=>{
  for (const bad of [
    'Rice is only ₹99 today. Which one?',
    'Rice is safe for you and nut-free. Which one?',
    'I added Rice to your cart for ₹200.',
    'Pick D0002, it is great. Which one would you like?',
    'Order at https://example.test now. Which one?',
    'Rice is a healthy vegetarian choice at ₹200. Which one?',
    'Rice. Curry. Both. Great. Really. Which one?',
    Error('timeout'),
  ]) {
    const f=conversational()
    f.model.writer=writer(bad).w
    const out=await f.send('show me something',{tool:'search_restaurants',args:{}})
    assert.match(text(out),/^Here are 2 vegetarian options\./,String(bad))
  }
})

test('layer 3 is never used for cart, checkout, preview, tracking or safety replies',async()=>{
  const f=conversational()
  const {w,seen}=writer('Rice at ₹200 is lovely. Which one would you like?')
  f.model.writer=w
  await f.send('show me rice',{tool:'search_restaurants',args:{query:'rice'}})
  await f.send('add the second one',{tool:'add_to_cart',mode:'add',quantity:1,dish_id:'D0002'})
  await f.send('checkout')
  await f.send('yes')
  await f.send('where is my order?')
  await f.send('I have diabetes, show me food')
  assert.equal(seen.length,1)
  assert.equal(f.stats.placed,1)
})

test('checkers: catalogue names may contain allergen words; everything else is checked',()=>{
  const facts:WriterInput={message:'x',cap:299,options:[{name:'Egg Curry',restaurant:'Spice Hub',price:249,rating:4.3,spice:3,eta:30}]}
  assert.ok(checkedWriting('Egg Curry from Spice Hub is ₹249 and rated 4.3. Want it?',facts))
  assert.ok(checkedWriting('Egg Curry arrives in about 30 minutes, all within your ₹299 limit. Want it?',facts))
  assert.equal(checkedWriting('Egg Curry has no eggs. Want it?',facts),undefined)
  assert.equal(checkedWriting('Egg Curry is ₹199 today. Want it?',facts),undefined)
  assert.equal(checkedWriting('Egg Curry is rated 4.9. Want it?',facts),undefined)
  assert.equal(checkedWriting('- Egg Curry ₹249\n- more',facts),undefined)
  assert.equal(checkedReply('Hey there! What are you craving?'),'Hey there! What are you craving?')
  assert.equal(checkedReply('Order 2 now'),undefined)
  assert.equal(checkedReply('That is allergen free'),undefined)
})

test('a dish-like phrase is the planner’s to read; Genie’s own food question still searches locally',async()=>{
  const f=conversational()
  // R34 searched the whole phrase as a dish ("craving something legendary" is not on any menu).
  await f.send('craving something legendary',{tool:'suggest'})
  assert.equal(f.inputs.length,1)
  assert.doesNotMatch(JSON.stringify(f.argsFor('search_restaurants')),/legendary/)
})

test('rule planner (no AI): plain hunger phrasing now suggests food instead of asking for a dish',async()=>{
  for (const m of ["I'm hungry, let's order something great",'im hungry','feed me','surprise me','bhook lagi hai',
    'kuch accha khilao','something tasty','i want something yummy']) {
    const f=fixture()
    const events:Event[]=[]
    const {turn}=await import('../../src/agent/genie.ts')
    await turn(f.state,m,{model:createLocalPlanner(),tools:f.tools,now:()=>now,signal:new AbortController().signal,
      emit:e=>events.push(e),profileVersion:1})
    const said=text(events)
    assert.match(said,/started with|other options/,m)
    assert.doesNotMatch(said,/didn’t catch|isn’t on any open menu|paused/,m)
    assert.deepEqual(f.argsFor('add_to_cart'),[],m)
  }
})

test('suggest proposals with unknown fields are rejected by the adapter schema',async()=>{
  const {proposal}=await import('../../src/agent/gemini.server.ts')
  assert.deepEqual(proposal('suggest',{spice:'mild'}),{tool:'suggest',spice:'mild'} satisfies Proposal)
  assert.throws(()=>proposal('suggest',{spice:'extra hot'}))
  assert.throws(()=>proposal('reply',{intent:'chat',text:'x'.repeat(281)}))
  assert.throws(()=>proposal('reply',{intent:'place_order'}))
  assert.throws(()=>proposal('usual',{restaurant:'x',dish_id:'D0001'}))
  assert.throws(()=>proposal('place_order',{}))
})

test('“low price” is about money; “low sugar” and other low-X diet words still hold before any planner',async()=>{
  const f=conversational()
  const out=await f.send('low price meals')
  assert.match(text(out),/most you’d like to spend\?/)
  for (const m of ['low sugar dessert','low sodium food']) {
    const g=conversational()
    const held=await g.send(m,{tool:'suggest'})
    assert.match(text(held),/paused/,m)
    assert.equal(g.inputs.length,0,m)
  }
})

test('a model cuisine outside the catalogue list is dropped, a case variant is made canonical',async()=>{
  const {proposal}=await import('../../src/agent/gemini.server.ts')
  assert.deepEqual(proposal('suggest',{cuisine:'Jain',query:'lunch'}),{tool:'suggest',query:'lunch'})
  assert.deepEqual(proposal('search_restaurants',{cuisine:'south indian',max_price:300}),
    {tool:'search_restaurants',args:{cuisine:'South Indian',max_price:300}})
  assert.deepEqual(proposal('search_restaurants',{cuisine:'Light'}),{tool:'search_restaurants',args:{}})
})

test('an open AI suggestion that matches nothing is widened once, keeping the hard limits',async()=>{
  const f=conversational()
  const call=f.tools.call
  f.tools.call=async(tool,args)=>{
    const r=await call(tool,args)
    if (tool==='search_restaurants'&&args.query!==undefined) return {...r,data:{...(r.data as object),restaurants:[]}}
    return r
  }
  const out=await f.send('something light under 300',{tool:'suggest',query:'light jain lunch',spice:'mild'})
  assert.match(text(out),/couldn’t find exactly that.*up to ₹299/)
  assert.ok(f.state.choices.length>0&&f.state.choices.every(c=>c.price<=299))
  assert.deepEqual(writes(f),[])
})

test('code owns limits: AI price, time and city fields are dropped; stated limits still apply',async()=>{
  const f=conversational()
  await f.send('paneer biryani for two',{tool:'search_restaurants',args:{query:'paneer biryani',cuisine:'Biryani',max_price:500,city:'Delhi',min_rating:4,max_eta_minutes:20}})
  assert.deepEqual(f.argsFor('search_restaurants').at(-1),{query:'paneer biryani'})
  const g=conversational()
  await g.send('dosa under 300 rated 4+',{tool:'search_restaurants',args:{query:'dosa',max_price:900,min_rating:4}})
  assert.deepEqual(g.argsFor('search_restaurants').at(-1),{query:'dosa',min_rating:4,max_price:299})
})

test('dishes named in the query come before restaurant-name matches',async()=>{
  const f=conversational()
  await f.send('best rice please',{tool:'search_restaurants',args:{query:'rice'}})
  assert.equal(f.state.choices[0].name,'Rice')
})

test('R39: a word found only in a restaurant’s name is not a dish: “not on the menu”, then labelled alternatives',async()=>{
  // The only restaurant is a dessert shop whose name contains the word, like Bengaluru's "Biryani Express 31".
  const f=conversational()
  f.searchExtra.name='Biryani Express 31'
  f.searchExtra.cuisine='Desserts'
  const out=await f.send('best biryani near me',{tool:'search_restaurants',args:{query:'biryani'}})
  assert.match(text(out),/^“biryani” isn’t on any open menu near you/)
  assert.doesNotMatch(text(out),/is on the menu, but not within|No dish called/)
  // Naming the restaurant still finds it (two of its name words, or its number).
  for (const query of ['biryani express','biryani 31']) {
    const g=conversational()
    g.searchExtra.name='Biryani Express 31'
    g.searchExtra.cuisine='Desserts'
    await g.send('show me '+query,{tool:'search_restaurants',args:{query}})
    assert.equal(g.state.choices.length,2,query)
  }
  // A dish whose own name has the word is always kept, whatever the restaurant is called.
  const h=conversational()
  h.searchExtra.name='Rice Bowl 9'
  await h.send('rice please',{tool:'search_restaurants',args:{query:'rice'}})
  assert.deepEqual(h.state.choices.map(c=>c.name),['Rice'])
})

test('next prompts: predicted by code from the turn’s outcome; Yes and No during approval; none during pauses',async()=>{
  const {NEXT_PROMPTS}=await import('../../src/agent/contract.ts')
  const f=conversational()
  const {GENERAL_CHIPS}=await import('../../src/agent/suggest.ts')
  const general=(c:string)=>(GENERAL_CHIPS as readonly string[]).includes(c)
  await f.send('hello')
  // R44: with nothing shown and an empty cart, code's general pair rotates (suggest.ts generalPair).
  assert.equal(f.state.next.length,2)
  assert.ok(f.state.next.every(general),f.state.next.join())
  await f.send('surprise me')
  assert.deepEqual(f.state.next,['Add the first one','Something mild'])
  await f.send('Add the first one')
  assert.deepEqual(f.state.next,['Checkout','Show my cart'])
  await f.send('Checkout')
  assert.deepEqual(f.state.next,['Yes','No'],'R37: the pending approval offers exactly Yes and No')
  assert.equal(f.stats.placed,0,'showing the chips places nothing')
  await f.send('Yes')
  assert.equal(f.stats.placed,1)
  assert.equal(f.state.next[0],'Where is my order?')
  assert.ok(general(f.state.next[1]!),f.state.next.join())
  // Every suggested prompt is an exact command: tapping one never needs the AI planner.
  assert.equal(f.inputs.length,0)
  for (const p of f.state.next) assert.ok((NEXT_PROMPTS as readonly string[]).includes(p))
  await f.send('Where is my order?')
  assert.equal(f.inputs.length,0)
  const g=conversational()
  await g.send('I have diabetes, show me food')
  assert.deepEqual(g.state.next,[])
  // R46: a recognised allergy is not a pause (menu-tag rule), so ordinary starting chips are offered.
  const h=conversational()
  await h.send('avoid peanuts')
  assert.ok(h.state.next.length>0 && h.state.next.every(p=>(NEXT_PROMPTS as readonly string[]).includes(p)))
})

test('next prompts: a portion question offers 1 and 2, and the chip completes the add',async()=>{
  const f=conversational()
  await f.send('rice for two',{tool:'search_restaurants',args:{query:'rice'}})
  await f.send('Add the first one')
  assert.deepEqual(f.state.next,['1','2'])
  await f.send('2')
  assert.equal(f.inputs.length,1)
  assert.equal([...f.cart.values()].reduce((a,b)=>a+b,0),2)
})

test('the page accepts only listed next prompts in the done frame',async()=>{
  const {readChat}=await import('../../src/agent/availability.ts')
  const cart={version:1,items:[],total:0,blocked:false,budget:500,restrictions:{saved:{diet:'veg',allergens:[],unknown:false,acknowledged:false},
    chat:{diets:[],allergens:[],unverified:false,cap:null},blockedItems:[]}}
  const stream=(next:unknown)=>new Response([JSON.stringify({type:'cart',cart}),JSON.stringify({type:'done',cursor:'c',model:true,checkout:true,useHistory:false,next})].join('\n')+'\n')
  assert.equal((await readChat(stream(['Checkout','Show my cart']),()=>{})).kind,'ready')
  assert.equal((await readChat(stream(['Add the first one','Show more','Something mild']),()=>{})).kind,'ready','R37: up to 3')
  assert.equal((await readChat(stream(['Yes','No']),()=>{})).kind,'ready')
  assert.equal((await readChat(stream(undefined),()=>{})).kind,'ready')
  for (const bad of [['yes'],['Checkout','Checkout'],['Checkout','Show my cart','Surprise me','Something mild'],['place my order'],'Checkout'])
    assert.equal((await readChat(stream(bad),()=>{})).kind,'interrupted',JSON.stringify(bad))
})

test('hybrid chips: the AI’s picks are used only where they fit the state; code fills or replaces the rest',async()=>{
  const off=conversational()
  await off.send('something for dinner',{tool:'suggest',next:['Surprise me']} as unknown as Proposal)
  assert.deepEqual(off.state.next,['Add the first one','Something mild'],'opt-in only: without aiChips code picks')
  assert.equal(off.state.nextFrom,'code')
  const f=conversational()
  f.model.aiChips=true
  const ai=(p:object,next:unknown)=>({...p,next}) as unknown as Proposal
  // Choices shown, empty cart: "Checkout" does not fit and is dropped; one usable pick is kept and code fills the second.
  await f.send('something for dinner',ai({tool:'suggest'},['Checkout','Surprise me']))
  assert.deepEqual(f.state.next,['Surprise me','Add the first one'])
  assert.equal(f.state.nextFrom,'ai')
  // The pick never changes the action: the search ran and nothing was written.
  assert.equal(f.argsFor('search_restaurants').length,1)
  assert.deepEqual(writes(f),[])
  // Nothing usable (consent words, unknown text, wrong state): code picks, as without AI.
  await f.send('ok show me more',ai({tool:'search_restaurants',args:{query:'rice'}},['yes','place my order','Where is my order?','1']))
  assert.deepEqual(f.state.next,['Add the first one','Something mild'])
  assert.equal(f.state.nextFrom,'code')
  // A fast-path turn makes no AI call, so code picks.
  await f.send('Add the first one')
  assert.deepEqual(f.state.next,['Checkout','Show my cart'])
  // Small talk with a cart: the AI may prefer "Show my cart" first.
  await f.send('ugh what a day',ai({tool:'reply',intent:'chat'},['Show my cart','Something mild']))
  assert.deepEqual(f.state.next,['Show my cart','Something mild'])
  // Approval pending: only code's Yes and No, whatever the AI picked.
  await f.send('review my order',ai({tool:'preview_order'},['Checkout']))
  assert.deepEqual(f.state.next,['Yes','No'])
  assert.equal(f.state.nextFrom,'code')
  assert.equal(f.stats.placed,0)
})

test('hybrid chips: a pause or safety question shows no chip even with AI picks',async()=>{
  const f=conversational()
  f.model.aiChips=true
  await f.send('I have diabetes, show me food',{tool:'suggest',next:['Surprise me']} as unknown as Proposal)
  assert.deepEqual(f.state.next,[])
  assert.equal(f.inputs.length,0)
})

test('R37 Yes and No chips: No stops the approval; Yes sends the plain word, so the second challenge still applies',async()=>{
  const f=conversational(1) // D0001 ₹1000 in the cart, budget 2000
  await f.send('Checkout')
  assert.deepEqual(f.state.next,['Yes','No'])
  await f.send('No')
  assert.equal(f.state.pending,undefined)
  assert.equal(f.stats.placed,0)
  assert.notDeepEqual(f.state.next,['Yes','No'],'no consent chip once nothing is pending')
  // Above ₹2,000: the first Yes gets the server challenge, and the chips stay Yes and No for that second answer.
  const g=conversational(3)
  await g.send('Checkout')
  await g.send('Yes')
  assert.equal(g.stats.placed,0)
  assert.deepEqual(g.state.next,['Yes','No'])
  await g.send('Yes')
  assert.equal(g.stats.placed,1)
  // Yes and No never reach an AI planner's chip list.
  const {actions}=await import('../../src/agent/gemini.server.ts')
  const offered=(actions.suggest.properties.next as {items:{enum:string[]}}).items.enum
  assert.ok(!offered.includes('Yes')&&!offered.includes('No'))
})

test('R37 closing soon: the server’s heads-up is shown on the review and in the reply; malformed values are dropped',async()=>{
  const f=conversational(1)
  f.previewExtra.restaurant_name='Chaat Hub 1'
  f.previewExtra.closes_soon={closes_at:'23:00',minutes_left:40}
  let out=await f.send('Checkout')
  const card=out.find(e=>e.type==='preview') as {summary:{closing?:unknown}}|undefined
  assert.deepEqual(card?.summary.closing,{restaurant:'Chaat Hub 1',at:'23:00',minutes:40})
  assert.match(text(out),/^Chaat Hub 1 closes at 23:00, 40 minutes left\. Reply yes/)
  // Ten minutes or less: the same plain sentence with "only".
  const u=conversational(1)
  u.previewExtra.restaurant_name='Chaat Hub 1'
  u.previewExtra.closes_soon={closes_at:'23:00',minutes_left:8}
  assert.match(text(await u.send('Checkout')),/^Chaat Hub 1 closes at 23:00, only 8 minutes left\. Reply yes/)
  for (const bad of [{closes_at:'11 pm',minutes_left:40},{closes_at:'23:00',minutes_left:90},{closes_at:'23:00',minutes_left:0},'soon'])
  {
    const g=conversational(1)
    g.previewExtra.restaurant_name='Chaat Hub 1'
    g.previewExtra.closes_soon=bad
    out=await g.send('Checkout')
    assert.equal((out.find(e=>e.type==='preview') as {summary:{closing?:unknown}}).summary.closing,undefined,JSON.stringify(bad))
    assert.doesNotMatch(text(out),/closes at/)
  }
  // No heads-up from the server: nothing is added.
  const h=conversational(1)
  out=await h.send('Checkout')
  assert.doesNotMatch(text(out),/closes at/)
})

test('R37 a dessert category is searched as the Desserts cuisine, never as a name (“Sweet House” is a Chinese restaurant)',async()=>{
  for (const query of ['sweet','sweets','something sweet','dessert','mithai','sweet dishes']) {
    const f=conversational()
    await f.send('order me something sweet',{tool:'suggest',query})
    assert.deepEqual(f.argsFor('search_restaurants')[0],{cuisine:'Desserts'},query)
  }
  // A specific dish keeps its own search (and its not-on-menu path).
  const g=conversational()
  await g.send('i want gulab jamun',{tool:'search_restaurants',args:{query:'gulab jamun'}})
  assert.equal(g.argsFor('search_restaurants')[0].query,'gulab jamun')
  // The rule planner gets the same treatment.
  const r=fixture()
  r.model.fallback=undefined
  await r.send('order something sweet',{tool:'search_restaurants',args:{query:'sweet'}})
  assert.equal(r.argsFor('search_restaurants')[0].query,undefined)
  assert.equal(r.argsFor('search_restaurants')[0].cuisine,'Desserts')
})

test('R37 Show more: offered only while the search has unseen options; nothing new keeps the shown options',async()=>{
  const f=conversational()
  await f.send('surprise me')
  const shown=f.state.choices.map(c=>c.id)
  assert.ok(shown.length>0)
  assert.equal(f.state.more?.left,0,'the fixture returns every dish at once')
  assert.ok(!f.state.next.includes('Show more'))
  const out=await f.send('show more')
  assert.equal(f.inputs.length,0,'no AI call')
  assert.match(text(out),/That’s everything I found for that search/)
  assert.deepEqual(f.state.choices.map(c=>c.id),shown,'previous options stay valid')
  // With unseen options, the chip appears next to Add the first one.
  f.state.more={...f.state.more!,left:4}
  const {suggestNext}=await import('../../src/agent/genie.ts')
  const next=suggestNext(f.state,{version:1,items:[],total:0,blocked:false,budget:2000,
    restrictions:{saved:{diet:'veg',allergens:[],unknown:false,acknowledged:false},chat:{diets:[],allergens:[],unverified:false,cap:null},blockedItems:[]}},
    {model:true,checkout:true,failed:false,mildShown:false})
  assert.deepEqual(next,['Add the first one','Show more','Something mild'])
})

test('R47: "make it two" with an empty cart asks which dish, whatever the AI proposed, and writes nothing',async()=>{
  for (const proposal of [{tool:'view_cart'},{tool:'add_to_cart',mode:'set',quantity:2}] as Proposal[]) {
    const f=conversational()
    const out=await f.send('make it two',proposal)
    assert.match(text(out),/^Your cart is empty, so there’s nothing to change yet\. Which dish would you like, and how many\?$/,JSON.stringify(proposal))
    assert.deepEqual(writes(f),[])
  }
  const f=conversational()
  assert.match(text(await f.send('show my cart',{tool:'view_cart'})),/^Your cart is empty\.$/,'a plain cart request is unchanged')
})
