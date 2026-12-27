// Synthetic R13 controller probes. No provider, network, database or real orders.
import assert from 'node:assert/strict'
import test from 'node:test'
import {add,fixture,menu,preview,now} from './fixture.ts'
import {newConversation,turn} from '../../src/agent/genie.ts'
import type {Event} from '../../src/agent/contract.ts'

const reply=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>e.text).join(' ')
const view={tool:'view_cart'} as const
const swap={tool:'swap_milder',dish_id:'D0001'} as const
const set={...add,mode:'set',quantity:5} as const
const remove={...set,quantity:0} as const
const namedSwap='swap the paneer for something less spicy'

for (const text of ['please stop using my order history','stop using order history please',
  'turn off order history','disable order history','Please, do not use my order history!']) {
  test('H1 '+text,async()=>{
    const f=fixture(1)
    await f.send('use order history')
    await f.send('avoid dairy',view)
    await f.send('checkout',preview)
    f.state.recentOrders.push('TEST')
    f.state.lastOrder='TEST'
    await f.send(text,add)
    assert.equal(f.state.useHistory,false)
    assert.deepEqual(f.state.recentOrders,[])
    assert.deepEqual(f.state.history,[])
    assert.equal(f.state.lastOrder,'TEST')
    // R46: a recognised chat allergen follows the menu-tag rule (covered) instead of pausing recommendations.
    assert.deepEqual(f.state.limits.covered,['dairy'])
    assert.equal(f.state.limits.hold,false)
    await f.send('yes')
    assert.equal(f.stats.placed,0,'the history change withdrew the earlier preview')
    await f.send('please use my order history?')
    assert.equal(f.state.useHistory,false)
    await f.send('please use my order history')
    assert.equal(f.state.useHistory,true)
  })
}

test('H1 an outage or mixed exclusion cannot prevent opt-out or clear a restriction',async()=>{
  for (const extra of [' and no sesame',', no peanuts','']) {
    const f=fixture(1)
    await f.send('use order history')
    f.state.recentOrders.push('TEST')
    if (!extra) await f.send('avoid sesame',view)
    const call=f.tools.call
    f.tools.call=async()=>{throw Error()}
    await f.send('disable order history'+extra)
    f.tools.call=call
    assert.equal(f.state.useHistory,false)
    assert.deepEqual(f.state.recentOrders,[])
    await f.send('food only')
    await f.send('checkout',preview)
    await f.send('yes')
    assert.deepEqual(f.argsFor('preview_order'),[])
    assert.equal(f.stats.placed,0)
  }
})

for (const [text,expected] of [
  ['under 30-minute delivery',{max_eta_minutes:29}],['under 30‑min',{max_eta_minutes:29}],
  ['in 1 hour 30 minutes',{max_eta_minutes:90}],['under 1 hour and 30 minutes',{max_eta_minutes:89}],
  ['under 300 rupees',{max_price:299}],['under 300rs',{max_price:299}],
  ['under 300rs and under 30-minute delivery',{max_price:299,max_eta_minutes:29}],
] as const) test('U1b/c '+text,async()=>{
  const f=fixture()
  await f.send(text,{tool:'search_restaurants',args:{}})
  assert.deepEqual(f.argsFor('search_restaurants'),[expected])
  assert.equal(f.state.limits.cap,'max_price' in expected?299:undefined)
  assert.equal(f.state.limits.hold,false)
})

test('U1c unitless decimal needs an explicit unit, without approval or an invented cap',async()=>{
  for (const unit of ['hours','minutes','rupees']) {
    const f=fixture(1)
    await f.send('I am vegetarian')
    await f.send('checkout under 1500',preview)
    const prompt=reply(await f.send('under 1.5',preview))
    assert.match(prompt,/hours.*minutes.*rupees/i)
    assert.equal(f.state.limits.cap,undefined,'R57: the earlier ₹1,499 belonged to that checkout message')
    await f.send('yes')
    await f.send('')
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.argsFor('preview_order').length,1)
    assert.equal(f.stats.placed,0)
    await f.send(unit,preview)
    assert.equal(f.state.limits.etaMinutes,unit==='hours'?89:unit==='minutes'?1:undefined)
    assert.equal(f.state.limits.cap,unit==='rupees'?1:undefined)
    assert.equal(f.state.limits.hold,false)
    assert.ok(f.state.limits.diets.has('veg'))
    assert.equal(f.argsFor('preview_order').length,1)
    await f.send('show menu',menu)
    assert.equal(f.argsFor('get_menu').length,2) // original preview rechecked the chat diet
  }
})

test('U1/U2 unknown exclusions survive unit, food and preference follow-ups',async()=>{
  for (const text of ['under 1.5 without sesame','under 30-minutes no peanuts and sesame',
    'I like rice and dal but no peanuts or sesame','I prefer mild food and am allergic to tahini',
    'I like rice and dal but no peanuts and cannot eat sesame','no peanuts and sesame']) {
    const f=fixture(1)
    await f.send('I want khichdi')
    await f.send(text,preview)
    for (const s of ['hours','no peanuts','food only','reset tastes','checkout','yes']) await f.send(s,preview)
    assert.equal(f.state.limits.hold,true,text)
    assert.deepEqual(f.argsFor('search_restaurants'),[],text)
    assert.deepEqual(f.argsFor('preview_order'),[],text)
    assert.equal(f.stats.placed,0)
  }
})

for (const text of ['I like rice and dal but no peanuts','I prefer mild food and am allergic to peanuts',
  "I'm vegetarian but allergic to peanuts",'no peanuts']) test('U2b/c '+text,async()=>{
  for (const pending of [false,true]) {
    const f=fixture(1)
    if (pending) await f.send('I want khichdi')
    await f.send(text,view)
    assert.equal(f.state.limits.hold,false)
    assert.deepEqual(f.state.limits.covered,['peanut'])
    if (text.includes('vegetarian')) assert.ok(f.state.limits.diets.has('veg'))
    if (text.includes('mild')) assert.equal(f.state.tastes.spice,'mild')
    assert.deepEqual(f.argsFor('search_restaurants'),[])
    if (!pending) await f.send('show menu',menu)
    // R46: the peanut-tagged D0001 is left out (and its cart line blocks checkout); the untagged D0002 may be shown.
    assert.ok(f.state.choices.every(c=>c.id==='D0002'))
    await f.send('checkout',preview)
    await f.send('yes')
    assert.deepEqual(f.argsFor('preview_order'),[])
    assert.equal(f.stats.placed,0)
  }
})

test('Q1 spelled quantities edit one line, zero calls for explicit removal',async()=>{
  for (const [word,n] of [['six',6],['seven',7],['eight',8],['nine',9],['ten',10]] as const) {
    const f=fixture(1)
    await f.send('make it '+word,{...set,quantity:n})
    assert.equal(f.cart.get('D0001'),n)
    assert.equal(f.state.limits.hold,false)
  }
  for (const zero of ['zero','0']) {
    const f=fixture(1)
    await f.send('checkout',preview)
    assert.match(reply(await f.send('make it '+zero,remove)),/^To remove Curry, use the − button in the cart\.$/) // R42: names, no dish id
    await f.send('yes')
    assert.deepEqual(f.argsFor('add_to_cart'),[])
    assert.equal(f.stats.placed,0)
    assert.equal(f.state.limits.hold,false)
    await f.send('remove D0001',remove)
    assert.equal(f.cart.size,0)
  }
})

test('Q2 punctuation permits only an immediate unambiguous correction',async()=>{
  const f=fixture(1)
  await f.send('make it two',set)
  await f.send('Make it 2.',set)
  assert.equal(f.inputs.length,1)
  assert.equal(f.cart.get('D0001'),2)
  for (const reason of ['question','profile','cart','price','restriction','interruption','other count','mixed']) {
    const g=fixture(1)
    await g.send('make it two',set)
    if (reason==='cart') g.stats.revision++
    if (reason==='price') g.dishes[0].price++
    if (reason==='profile') g.stats.profile++
    if (reason==='restriction') await g.send('I cannot eat peanuts',view)
    if (reason==='interruption') await g.send('yes')
    await g.send(reason==='question'?'make it 2?':reason==='other count'?'make it 3.':
      reason==='mixed'?'make it 2. without sesame':'make it 2.',set)
    assert.deepEqual(g.argsFor('add_to_cart'),[],reason)
    assert.equal(g.stats.placed,0)
  }
})

test('M4 a grounded milder swap offers options, then replaces the line in one write only on an explicit pick',async()=>{
  const f=fixture(2)
  f.dishes[0].name='Paneer'
  const events=await f.send(namedSwap,swap)
  assert.match(reply(events),/Milder options than Paneer \(spice 4\/5\): 1\. Rice \(₹200, spice 1\/5\)/)
  assert.match(reply(events),/keeping 2 portions/)
  assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'])
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  const picked=await f.send('first',{...add,dish_id:'D0002'})
  assert.match(reply(picked),/^Swapped Paneer for 2 × Rice \(₹200 each\)\. Your cart total is now ₹400 for 2 items\./)
  for (const text of ['D0002','Rice','add D0002']) await f.send(text,{...add,dish_id:'D0002'})
  assert.deepEqual(f.argsFor('add_to_cart'),[{dish_id:'D0002',quantity:2,mode:'add',expected_version:1,replace_dish_id:'D0001'}])
  assert.deepEqual([...f.cart],[['D0002',2]])
  for (const why of ['unrelated','duplicate','wrong id','question','allergy','spice','stale']) {
    const g=fixture(1)
    if (why!=='unrelated') g.dishes[0].name='Paneer'
    if (why==='duplicate') {
      g.dishes.push({...g.dishes[0],id:'D0003'})
      g.cart.set('D0003',1)
    }
    if (why==='allergy') {
      g.dishes[1].allergens=['peanut']
      await g.send('no peanuts',view)
    }
    if (why==='spice') g.dishes[1].spice_level=4
    const result=await g.send(namedSwap+(why==='question'?'?':''),why==='wrong id'?{...swap,dish_id:'D0002'}:swap)
    if (why==='stale') g.stats.revision++
    else assert.doesNotMatch(reply(result),/D0002|Rice/,why)
    await g.send('first',add)
    assert.deepEqual(g.argsFor('add_to_cart'),[],why)
  }
})

// Seed the state left by a previous controller or a legitimate multi-line edit.
// A fresh process has no knowledge of which of these happened.
function twoLines() {
  const f=fixture(1)
  f.cart.set('D0002',1)
  f.stats.revision++
  return f
}

test('preexisting two-line cart still requires review after reset and permits explicit removal',async()=>{
  for (const restart of [true,false]) {
    const f=twoLines()
    if (restart) Object.assign(f.state,newConversation())
    await f.send('')
    assert.match(reply(await f.send('checkout',preview)),/^Your cart contains 1 × Curry, 1 × Rice for ₹1,200\. To keep every item, reply “preview all items”\./) // R42: names, no dish ids
    await f.send('yes')
    assert.deepEqual(f.argsFor('preview_order'),[])
    assert.equal(f.stats.placed,0)
    await f.send('remove D0001',remove)
    await f.send('yes')
    assert.equal(f.stats.placed,0)
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.stats.placed,1)
  }
})

test('multi-line preview requires a fresh explicit choice bound to the displayed snapshot',async()=>{
  for (const reason of ['cart','profile','restriction','sync','question','yes','valid']) {
    const f=twoLines()
    await f.send('preview all items',preview) // unprompted
    assert.deepEqual(f.argsFor('preview_order'),[])
    const prompt=reply(await f.send('checkout',preview))
    assert.match(prompt,/preview all items/i)
    if (reason==='cart') f.stats.revision++
    if (reason==='profile') f.stats.profile++
    if (reason==='restriction') await f.send('no peanuts',view)
    if (reason==='sync') await f.send('')
    if (reason==='yes') await f.send('yes')
    await f.send(reason==='question'?'preview all items?':'preview all items',preview)
    assert.equal(f.argsFor('preview_order').length,reason==='valid'?1:0,reason)
    assert.equal(f.stats.placed,0)
    await f.send('yes')
    assert.equal(f.stats.placed,reason==='valid'?1:0,reason)
  }
})

// R34: the swap is one versioned write (replace_dish_id), so there is no intermediate cart to observe. Run B exactly
// before A's write: B's change bumps the version, A's write is rejected as a conflict and changes nothing.
for (const race of ['preview','edit']) test('R16 '+race+' in another session never sees a half swap, and a swap never overwrites it',async()=>{
  const f=fixture(1)
  const other=newConversation()
  const events:Event[]=[]
  async function second(message:string) {
    await turn(other,message,{model:{async decide(){return preview}},tools:f.tools,now:()=>now,
      signal:new AbortController().signal,emit:e=>events.push(e),profileVersion:1})
  }
  await second('')
  await f.send('something less spicy',swap)
  const call=f.tools.call
  const orders:string[][]=[]
  f.tools.call=async(t,a)=>{
    if (t==='place_order') orders.push([...f.cart.keys()])
    if (t==='add_to_cart' && a.replace_dish_id!==undefined) {
      if (race==='edit') await call('add_to_cart',{dish_id:'D0001',mode:'set',quantity:3,expected_version:1})
      else for (const m of ['','checkout','yes']) await second(m)
    }
    return call(t,a)
  }
  const result=await f.send('first',add)
  assert.deepEqual([...f.cart],race==='edit'?[['D0001',3]]:[])
  assert.deepEqual(orders,race==='edit'?[]:[['D0001']])
  assert.deepEqual(f.argsFor('add_to_cart'),[...race==='edit'?[{dish_id:'D0001',mode:'set',quantity:3,expected_version:1}]:[],
    {dish_id:'D0002',quantity:1,mode:'add',expected_version:1,replace_dish_id:'D0001'}])
  assert.match(reply(result),/cart changed.*did not apply/i)
  assert.doesNotMatch(reply(result),/swapped|your cart (?:total )?is now/i)
  assert.ok(events.filter(e=>e.type==='preview').every(e=>e.type==='preview'&&JSON.stringify(e.summary.items.map(i=>i.dish_id))==='["D0001"]'))
})

test('U1 a time limit cannot silently become a model price or be ignored on the current cart',async()=>{
  const f=fixture(1)
  await f.send('under 30‑min',{tool:'preview_order',max_total:29})
  assert.equal(f.state.limits.cap,undefined)
  assert.deepEqual(f.argsFor('preview_order'),[])
  await f.send('checkout',preview)
  assert.deepEqual(f.argsFor('preview_order'),[{}])
  const call=f.tools.call
  f.tools.call=async(t,a)=>{
    const result=await call(t,a)
    if (t==='view_cart') Object.assign(result.data as object,{eta_minutes:30})
    return result
  }
  await f.send('yes')
  assert.equal(f.stats.placed,0)
  await f.send('checkout',preview)
  assert.equal(f.argsFor('preview_order').length,1)
  const g=fixture(1)
  await g.send('under 1.5',preview)
  await g.send('minutes',preview)
  await g.send('checkout',preview)
  await g.send('yes')
  assert.deepEqual(g.argsFor('preview_order'),[])
  assert.equal(g.stats.placed,0)
  for (const text of ['under 30 km','under 30-seconds','under 30minz','under 30 calories']) {
    const h=fixture(1)
    await h.send(text,preview)
    assert.equal(h.state.limits.cap,undefined,text)
    assert.ok(h.state.limits.hold,text)
  }
})

test('compound favorites rank together, accept corrections and cannot promote an excluded dish',async()=>{
  const f=fixture()
  f.dishes[0].allowed=false
  f.dishes.push({...f.dishes[1],id:'D0003',name:'Dal'}, {...f.dishes[1],id:'D0004',name:'Dal',allowed:false})
  await f.send('I like rice and dal')
  await f.send('what do you recommend?')
  assert.deepEqual(f.argsFor('search_restaurants'),[{}])
  assert.deepEqual(f.state.choices.map(d=>d.id),['D0002','D0003'])
  await f.send('I dislike rice')
  await f.send('what do you recommend?')
  assert.deepEqual(f.argsFor('search_restaurants').at(-1),{query:'dal'})
  assert.deepEqual(f.state.choices.map(d=>d.id),['D0003'])
})

test('a model preview in response to an edit, swap or removal cannot solicit consent',async()=>{
  for (const message of ['make it six','remove D0001',namedSwap]) {
    const f=fixture(1)
    await f.send(message,preview)
    await f.send('yes')
    assert.deepEqual(f.argsFor('preview_order'),[],message)
    assert.equal(f.stats.placed,0)
  }
})

test('a question about keeping both is neither consent nor a persistent dietary hold',async()=>{
  const f=twoLines()
  await f.send('checkout',preview)
  await f.send('preview all items?',preview)
  await f.send('yes')
  assert.equal(f.state.limits.hold,false)
  assert.deepEqual(f.argsFor('preview_order'),[])
  assert.equal(f.stats.placed,0)
})

test('R16 a concurrent edit while A is choosing survives, including a new conversation',async()=>{
  const f=fixture(1)
  await f.send('less spicy',swap)
  await turn(f.state,'first',{model:{async decide(){
    await f.tools.call('add_to_cart',{dish_id:'D0001',mode:'set',quantity:3,expected_version:1})
    return add
  }},tools:f.tools,now:()=>now,signal:new AbortController().signal,emit:()=>{},profileVersion:1})
  // A's swap was pinned to the version it offered on, so it is rejected and B's edit survives.
  assert.deepEqual([...f.cart],[['D0001',3]])
  assert.equal(f.argsFor('add_to_cart').length,2)
  assert.equal(f.argsFor('add_to_cart')[1].replace_dish_id,'D0001')
  Object.assign(f.state,newConversation())
  await f.send('')
  await f.send('first',add)
  assert.equal(f.argsFor('add_to_cart').length,2)
})

test('on a two-line cart even an explicit keep-all requires both high-value approvals',async()=>{
  const f=twoLines()
  f.dishes[0].price=2000
  f.stats.revision++
  await f.send('')
  await f.send('checkout',preview)
  await f.send('preview all items')
  assert.equal(f.argsFor('preview_order').length,1)
  await f.send('yes')
  assert.equal(f.stats.placed,0)
  await f.send('yes')
  assert.equal(f.stats.placed,1)
})

test('R16 swap phrasing never falls back to a plain write or preview, stale suggestions or a legacy selection',async()=>{
  // R34: whatever the model proposes, swap phrasing only shows fresh milder options (no write). The next explicit pick
  // is the one atomic swap; "yes" without a preview places nothing.
  for (const proposal of [add,remove,preview,swap]) {
    const f=fixture(1)
    await f.send('show menu',menu)
    await f.send('something less spicy',proposal)
    assert.deepEqual(f.argsFor('add_to_cart'),[],proposal.tool)
    await f.send('first',add)
    await f.send('yes')
    assert.deepEqual(f.argsFor('add_to_cart'),[{dish_id:'D0002',quantity:1,mode:'add',expected_version:1,replace_dish_id:'D0001'}],proposal.tool)
    assert.deepEqual(f.argsFor('preview_order'),[],proposal.tool)
    assert.equal(f.stats.placed,0)
  }
  const f=fixture(1)
  await f.send('show menu',menu)
  f.state.swap='D0001'
  await f.send('second',add)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.deepEqual(f.state.choices,[])
  assert.equal(f.state.swap,undefined)
  await f.send('show menu',menu)
  await f.send('add D0002',add)
  assert.deepEqual([...f.cart],[['D0001',1],['D0002',1]])
})

for (const fault of ['none','noop','unchanged version','extra version','other line','reappeared','lost reply','read failure'])
  test('removal verifies the complete readback before reporting an update — '+fault,async()=>{
    const f=twoLines()
    const call=f.tools.call
    let attempts=0
    f.tools.call=async(t,a)=>{
      if (t==='view_cart' && attempts && fault==='read failure') throw Error()
      if (t!=='add_to_cart') return call(t,a)
      attempts++
      if (fault==='noop') return {isError:false,data:{}}
      const result=await call(t,a)
      if (fault==='lost reply') throw Error()
      if (fault==='unchanged version') f.stats.revision--
      if (fault==='extra version') f.stats.revision++
      if (fault==='other line') f.cart.set('D0002',2)
      if (fault==='reappeared') f.cart.set('D0001',3)
      return result
    }
    const events=await f.send('remove D0001',remove)
    assert.equal(attempts,1)
    if (fault==='none') {
      assert.deepEqual([...f.cart],[['D0002',1]])
      const verified=events.findIndex(e=>e.type==='cart'&&e.cart?.items.length===1&&e.cart.items[0].dish_id==='D0002')
      assert.ok(verified>=0 && events.findIndex(e=>e.type==='text'&&/^Removed .+\. Your cart total is now ₹[\d,]+ for 1 item\./.test(e.text))>verified)
    } else {
      assert.doesNotMatch(reply(events),/updated cart|removed|your cart (?:total )?is now/i)
      assert.match(reply(events),/couldn’t confirm whether that went through|unavailable/i)
    }
    await f.send('yes')
    assert.equal(f.stats.placed,0)
  })

test('R16 polite milder requests cannot silently add the sole stale menu option; only an explicit pick swaps',async()=>{
  for (const message of ['something   less spicy please','milder please','Please, something milder!',
    'something less spicy, please.','ｍｉｌｄｅｒ','less spicy!!']) {
    const f=fixture(1)
    f.dishes[0].allowed=false
    await f.send('show menu',menu)
    assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'])
    // The stale menu list is withdrawn: the milder request only offers fresh options and writes nothing.
    await f.send(message,add)
    assert.deepEqual(f.argsFor('add_to_cart'),[],message)
    // The explicit pick is a swap of the cart line, never a plain add of the stale option.
    await f.send('first',add)
    assert.deepEqual(f.argsFor('add_to_cart'),[{dish_id:'D0002',quantity:1,mode:'add',expected_version:1,replace_dish_id:'D0001'}],message)
  }
})

test('R16 a second session can only preview the original while a milder follow-up is pending',async()=>{
  const f=fixture(1)
  await f.send('something less spicy',swap)
  const b=newConversation()
  const events:Event[]=[]
  const options={tools:f.tools,now:()=>now,signal:new AbortController().signal,profileVersion:1}
  await turn(f.state,'first',{...options,emit:()=>{},model:{async decide(){
    for (const message of ['','checkout','preview all items','yes']) {
      await turn(b,message,{...options,model:{async decide(){return preview}},emit:e=>events.push(e)})
    }
    return add
  }}})
  assert.deepEqual(events.filter(e=>e.type==='preview').map(e=>e.summary.items.map(i=>i.dish_id)),[['D0001']])
  // B's preview did not change the cart, so A's swap applies in one write; B's earlier approval cannot place it.
  assert.deepEqual(f.argsFor('add_to_cart'),[{dish_id:'D0002',quantity:1,mode:'add',expected_version:1,replace_dish_id:'D0001'}])
  await turn(b,'yes',{...options,model:{async decide(){return preview}},emit:e=>events.push(e)})
  assert.equal(f.stats.placed,0)
})

test('explicit single-line removal preserves the newer quantity and never retries',async()=>{
  const f=fixture(1)
  const call=f.tools.call
  let attempts=0
  f.tools.call=async(t,a)=>{
    if (t==='add_to_cart') {
      attempts++
      await call('add_to_cart',{dish_id:'D0001',mode:'set',quantity:3,expected_version:1})
    }
    return call(t,a)
  }
  const text=reply(await f.send('remove D0001',remove))
  assert.equal(attempts,1)
  assert.match(text,/cart changed.*did not apply/i)
  assert.doesNotMatch(text,/updated cart|removed|your cart (?:total )?is now/i)
  assert.equal(f.stats.revision,2)
  assert.deepEqual([...f.cart],[['D0001',3]])
  assert.equal(f.argsFor('add_to_cart').at(-1)?.expected_version,1)
  f.tools.call=call
  await f.send('yes')
  assert.equal(f.stats.placed,0)
  assert.equal(f.stats.revision,2)
  assert.match(reply(await f.send('remove D0001',remove)),/^Removed .+\. Your cart is now empty\.$/)
  assert.equal(f.argsFor('add_to_cart').at(-1)?.expected_version,2)
  assert.equal(f.cart.size,0)
})

test('F3 history opt-out asks for the missing unit immediately and grants no approval',async()=>{
  const f=fixture(1)
  await f.send('use order history')
  await f.send('checkout',preview)
  const text=reply(await f.send('stop using order history and under 1.5'))
  assert.match(text,/history.*off/i)
  assert.match(text,/hours, minutes or rupees/i)
  assert.equal(f.state.useHistory,false)
  assert.equal(f.state.limits.cap,undefined)
  await f.send('yes')
  await f.send('hours')
  assert.equal(f.state.limits.etaMinutes,89)
  assert.equal(f.stats.placed,0)
})

test('F4 mixed reset explains the standalone command and preserves exclusions, history and hold',async()=>{
  for (const suffix of ['no peanuts','no sesame']) {
    const f=fixture(1)
    await f.send('I like rice')
    await f.send('use order history')
    const text=reply(await f.send('reset tastes and '+suffix,preview))
    assert.match(text,/reset tastes.*on its own/i)
    assert.equal(f.state.tastes.like,'rice')
    await f.send('reset tastes')
    assert.equal(f.state.tastes.like,undefined)
    assert.equal(f.state.useHistory,true)
    // R34/R46: a recognised allergen is kept (the tagged D0001 line then blocks checkout); an unrecognised one is a hold.
    if (suffix==='no peanuts') assert.deepEqual(f.state.limits.covered,['peanut'])
    else assert.ok(f.state.limits.hold)
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.stats.placed,0)
    assert.deepEqual(f.argsFor('preview_order'),[])
  }
})
