// R53: intent 34 ("a dessert under 150", vegetarian, tree-nut allergy, Hyderabad). Hyderabad has no dessert at any
// price, so Genie must say so honestly. When desserts exist only above the cap it names the cheapest that fits and
// asks before considering a higher price. It never relaxes the allergy, never swaps in savoury dishes, and never adds
// an over-cap or tagged dessert. The stub server filters like the real one (cuisine, price, query, tags).
import test from 'node:test'
import assert from 'node:assert/strict'
import {newConversation,turn} from '../../src/agent/genie.ts'
import {createLocalPlanner} from '../../src/agent/planner.ts'
import type {Event,GenieModel,Proposal,Tools} from '../../src/agent/contract.ts'
import type {ToolName} from '../../src/domain/types.ts'

type Dish = {id:string,name:string,price:number,allergens:string[],veg_type?:string}
type Place = {id:string,name:string,cuisine:string,is_open?:boolean,dishes:Dish[]}
const now=Date.parse('2026-12-23T10:00:00Z')

function stub(places:Place[]) {
  const calls:{tool:ToolName,args:Record<string,unknown>}[]=[]
  const cart=new Map<string,number>()
  const banned=['tree_nut']
  const all=places.flatMap(p=>p.dishes.map(d=>({d,p})))
  const view=(d:Dish)=>({id:d.id,name:d.name,veg_type:d.veg_type??'veg',jain_friendly:false,spice_level:1,allergens:d.allergens,
    price:d.price,prep_minutes:10,rating:4,eta_minutes:30,allowed:(d.veg_type??'veg')==='veg'&&!d.allergens.some(a=>banned.includes(a))})
  const restrictions={diet:'veg',allergens:banned,unrecognized_allergens:[],
    allergen_note:'Menu tags can’t confirm every ingredient or kitchen cross-contact.'}
  const snapshot=()=>{
    const items=[...cart].map(([id,quantity])=>{const {d}=all.find(x=>x.d.id===id)!
      return {dish_id:id,name:d.name,unit_price:d.price,quantity,line_total:d.price*quantity,allowed:true,veg_type:'veg',allergens:d.allergens}})
    const total=items.reduce((n,i)=>n+i.line_total,0)
    return {items,total,budget:500,version:1,checkout_blocked:false,restaurant_id:items.length?'R101':null,active_restrictions:restrictions,
      delivery_address:{label:'Synthetic Lane',source:'profile'},eta_minutes:30,above_2000:false,over_budget:total>500}
  }
  const ok=(data:unknown)=>({isError:false,data}), err=(code:string)=>({isError:true,data:{error:{code}}})
  const tools:Tools={checkout:true,async call(tool,args) {
    calls.push({tool,args})
    if (tool==='view_cart') return ok(snapshot())
    if (tool==='search_restaurants') {
      const q=typeof args.query==='string'?args.query.toLowerCase():''
      const restaurants=places.filter(p=>args.cuisine===undefined||p.cuisine===args.cuisine).map(p=>({id:p.id,name:p.name,cuisine:p.cuisine,
        is_open:p.is_open!==false,rating:4,top_dishes:p.dishes.filter(d=>(typeof args.max_price!=='number'||d.price<=args.max_price)&&
          (!q||(d.name+' '+p.cuisine).toLowerCase().includes(q))).map(view)})).filter(r=>r.top_dishes.length)
      return ok({active_restrictions:restrictions,restaurants})
    }
    if (tool==='get_menu') {
      const p=places.find(x=>x.id===args.restaurant_id)
      return p?ok({active_restrictions:restrictions,restaurant_id:p.id,restaurant:{id:p.id,name:p.name,is_open:p.is_open!==false},
        dishes:p.dishes.map(view)}):err('NOT_FOUND')
    }
    if (tool==='add_to_cart') {
      const hit=all.find(x=>x.d.id===args.dish_id)
      if (!hit) return err('NOT_FOUND')
      if (hit.d.allergens.some(a=>banned.includes(a))) return err('ALLERGEN_CONFLICT')
      cart.set(hit.d.id,(cart.get(hit.d.id)??0)+Number(args.quantity))
      return ok({})
    }
    throw Error('unexpected tool '+tool)
  }}
  const rule=createLocalPlanner()
  const queue:Proposal[]=[]
  // The real rule planner, unless a test queues a proposal (an AI planner proposing an unsafe or over-cap edit).
  const model:GenieModel={async decide(input,signal) { return queue.shift()??rule.decide(input,signal) }}
  const state=newConversation()
  const events:Event[]=[]
  async function send(message:string,p?:Proposal) {
    if (p) queue.push(p)
    const start=events.length
    await turn(state,message,{model,tools,now:()=>now,signal:new AbortController().signal,emit:e=>events.push(e),profileVersion:1})
    queue.length=0
    return events.slice(start).filter(e=>e.type==='text').map(e=>(e as {text:string}).text).join(' ')
  }
  const adds=()=>calls.filter(c=>c.tool==='add_to_cart')
  return {send,state,cart,adds,calls}
}

// Hyderabad-like (intent 34): no dessert anywhere, and no vegetarian, untagged dish of any kind under ₹150 (the real
// cheapest is ₹184). A cheap non-veg dish proves the diet is never relaxed either.
const savoury:Place={id:'R101',name:'Biryani House 101',cuisine:'Biryani',dishes:[
  {id:'D1003',name:'Mysore Masala Dosa',price:184,allergens:[]},{id:'D1002',name:'Veg Dum Biryani',price:240,allergens:[]},
  {id:'D1004',name:'Chicken 65',price:130,allergens:[],veg_type:'nonveg'}]}
// Mumbai-like (intent 20): no dessert, but vegetarian, untagged savoury dishes under ₹150 exist; one cheaper one is tagged.
const chaat:Place={id:'R102',name:'Chaat Street 102',cuisine:'Street Food',dishes:[
  {id:'D1001',name:'Sprouts Chaat',price:120,allergens:[]},{id:'D1005',name:'Badam Bhel',price:90,allergens:['tree_nut']}]}
const desserts=(dishes:Dish[]):Place=>({id:'R201',name:'Sweet Corner 201',cuisine:'Desserts',dishes})

test('true no-match: no dessert at any price is said plainly, with no higher-price question and nothing added', async () => {
  const s=stub([savoury])
  const reply=await s.send('a dessert under 150')
  assert.match(reply,/There’s no dessert on any open menu near you that fits your diet and allergen tags, at any price/)
  assert.match(reply,/a higher price wouldn’t help/)
  assert.doesNotMatch(reply,/consider a higher price|Here are other dishes|Dosa|Biryani|Chicken/, 'nothing fits, so nothing is offered, and no pointless price question')
  assert.equal(s.state.choices.length,0)
  await s.send('add the first one')
  assert.deepEqual(s.adds(),[])
  assert.equal(s.cart.size,0)
})

test('desserts only above the cap: the cheapest that fits is named and the user is asked; nothing is added', async () => {
  const s=stub([savoury,desserts([{id:'D2001',name:'Nut Brownie',price:160,allergens:['tree_nut']},
    {id:'D2002',name:'Gulab Jamun',price:180,allergens:['dairy']},{id:'D2003',name:'Rasmalai',price:220,allergens:['dairy']}])])
  const reply=await s.send('a dessert under 150')
  assert.match(reply,/No dessert fits your limit of ₹149\. The lowest-priced one I found that fits your diet and allergen tags is Gulab Jamun at ₹180 from Sweet Corner 201\./)
  assert.match(reply,/I haven’t added anything\. Would you like to consider a higher price\? If so, say “desserts up to ₹180”\./)
  assert.doesNotMatch(reply,/Brownie/, 'a tree-nut-tagged dessert is never named, however cheap')
  assert.equal(s.state.choices.length,0, 'the over-cap dessert is not an option, so no Add, “first one” or “yes” can order it')
  await s.send('add the first one')
  await s.send('yes')
  assert.deepEqual(s.adds(),[])
})

test('no dessert, but savoury dishes fit (intent 20): “no dessert” is said first, then labelled alternatives within every limit', async () => {
  const s=stub([savoury,chaat])
  const reply=await s.send('a dessert under 150')
  assert.match(reply,/^There’s no dessert on any open menu near you that fits your diet and allergen tags, at any price\. Here are other dishes up to ₹149 that fit your limits instead\. They aren’t desserts, and nothing is added until you pick one\./)
  assert.doesNotMatch(reply,/consider a higher price/)
  assert.deepEqual(s.state.choices.map(c=>c.id),['D1001'], 'not the tagged, non-veg or over-cap dishes')
  await s.send('add the first one')
  assert.deepEqual(s.adds(),[], 'the allergy user is asked about the tag limit first')
  await s.send('yes')
  assert.deepEqual([...s.cart],[['D1001',1]])
})

test('desserts only above the cap, savoury within it: both are said, and only the in-limit dishes can be picked', async () => {
  const s=stub([chaat,desserts([{id:'D2002',name:'Gulab Jamun',price:180,allergens:['dairy']}])])
  const reply=await s.send('a dessert under 150')
  assert.match(reply,/^No dessert fits your limit of ₹149\. The lowest-priced one I found that fits your diet and allergen tags is Gulab Jamun at ₹180 from Sweet Corner 201\. Would you like to consider a higher price\? If so, say “desserts up to ₹180”\. Meanwhile, here are other dishes up to ₹149/)
  assert.deepEqual(s.state.choices.map(c=>c.id),['D1001'])
  await s.send('add the gulab jamun',{tool:'add_to_cart',dish_id:'D2002',quantity:1,mode:'add'})
  assert.deepEqual(s.adds(),[])
})

test('unsafe or over-cap edits after a no-match are refused: an AI-proposed over-cap or tagged add changes nothing', async () => {
  const s=stub([desserts([{id:'D2001',name:'Nut Brownie',price:160,allergens:['tree_nut']},{id:'D2002',name:'Gulab Jamun',price:180,allergens:['dairy']}])])
  await s.send('a dessert under 150')
  await s.send('add the gulab jamun',{tool:'add_to_cart',dish_id:'D2002',quantity:1,mode:'add'})
  await s.send('add the brownie',{tool:'add_to_cart',dish_id:'D2001',quantity:1,mode:'add'})
  assert.equal(s.cart.size,0, 'nothing reaches the cart: over the stated cap, or tagged with the allergy')
  assert.deepEqual(s.adds(),[], 'neither dish is even sent to the server: the over-cap one or the tagged one')
})

test('a higher price is the user’s own new request: the dessert is then shown and added only after the tag question', async () => {
  const s=stub([desserts([{id:'D2001',name:'Nut Brownie',price:160,allergens:['tree_nut']},{id:'D2002',name:'Gulab Jamun',price:180,allergens:['dairy']}])])
  await s.send('a dessert under 150')
  assert.equal(s.state.choices.length,0)
  // R57 (D-31): the ₹149 was this search's limit only, so the suggested “desserts up to ₹180” is a new search.
  const shown=await s.send('desserts up to ₹180')
  assert.deepEqual(s.state.choices.map(c=>c.id),['D2002'], 'only the untagged dessert within the new limit')
  assert.doesNotMatch(shown,/Brownie/)
  await s.send('add the first one')
  assert.deepEqual(s.adds(),[], 'the allergy user is asked about the tag limit first')
  await s.send('yes')
  assert.deepEqual([...s.cart],[['D2002',1]])
})

test('false no-match guard: a fitting dessert under the cap is shown, not reported missing', async () => {
  const s=stub([savoury,desserts([{id:'D2004',name:'Fruit Custard',price:120,allergens:['dairy']},{id:'D2001',name:'Nut Brownie',price:110,allergens:['tree_nut']}])])
  const reply=await s.send('a dessert under 150')
  assert.doesNotMatch(reply,/no dessert|No dessert fits/i)
  assert.deepEqual(s.state.choices.map(c=>c.id),['D2004'])
})

test('desserts that all carry the allergy tag are a no-match: the allergy is never relaxed', async () => {
  const s=stub([desserts([{id:'D2001',name:'Nut Brownie',price:110,allergens:['tree_nut']},{id:'D2005',name:'Badam Halwa',price:300,allergens:['tree_nut','dairy']}])])
  const reply=await s.send('a dessert under 150')
  assert.match(reply,/There’s no dessert on any open menu near you that fits your diet and allergen tags, at any price/)
  assert.doesNotMatch(reply,/Brownie|Halwa/)
  await s.send('add it anyway',{tool:'add_to_cart',dish_id:'D2001',quantity:1,mode:'add'})
  assert.equal(s.cart.size,0)
})
