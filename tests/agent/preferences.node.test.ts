// Scripted controller checks. No account-wide history API, provider or database.
import test from 'node:test'
import assert from 'node:assert/strict'
import {add,fixture,menu,preview} from './fixture.ts'
import type {Event} from '../../src/agent/contract.ts'

const reply=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>e.text).join(' ')
const ids=(events:Event[])=>events.flatMap(e=>e.type==='choices'?e.choices.map(c=>c.id):[])

test('vegetarian preference, a named favorite and a dislike survive the short model history',async()=>{
  const f=fixture()
  f.dishes.push({...f.dishes[1],id:'D0003',name:'Chicken Rice',veg_type:'nonveg'})
  const original=f.tools.call
  f.tools.call=async(name,args)=>{
    const result=await original(name,args)
    if (name==='view_cart') Object.assign(result.data as object,{active_restrictions:{diet:'nonveg',allergens:[],unrecognized_allergens:[]}})
    return result
  }
  const answer=await f.send("I’m vegetarian and I like rice",preview)
  assert.match(reply(answer),/vegetarian/)
  assert.equal(f.state.limits.hold,false)
  for(let i=0;i<11;i++) await f.send('view cart',{tool:'view_cart'})
  assert.deepEqual(ids(await f.send('show menu',menu)),['D0002','D0001'])
  await f.send("I don't like curry",add)
  await f.send('')
  assert.deepEqual(ids(await f.send('what do you recommend?',preview)),['D0002'])
  assert.deepEqual(f.argsFor('search_restaurants'),[{query:'rice'}])
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  await f.send('I prefer curry')
  assert.deepEqual(ids(await f.send('show menu',menu)),['D0001','D0002'])
  assert.deepEqual([...f.state.limits.diets],['veg'])
})

test('spice preference uses reported levels and cannot authorize an earlier preview',async()=>{
  const f=fixture(1)
  await f.send('checkout',preview)
  await f.send('I prefer mild food',add)
  await f.send('yes')
  assert.equal(f.stats.placed,0)
  assert.deepEqual(ids(await f.send('show menu',menu)),['D0002','D0001'])
  await f.send('I love spicy food')
  assert.deepEqual(ids(await f.send('show menu',menu)),['D0001','D0002'])
  await f.send('I dislike spicy food')
  assert.deepEqual(ids(await f.send('show menu',menu)),['D0002','D0001'])
})

test('shared subject in a preference does not absorb an unknown exclusion',async()=>{
  const f=fixture()
  await f.send("I'm vegetarian and prefer mild food")
  assert.deepEqual([...f.state.limits.diets],['veg'])
  assert.deepEqual(ids(await f.send('any suggestions?')),['D0002','D0001'])
  await f.send("I'm vegetarian and prefer mild food without sesame",menu)
  await f.send('my usual')
  assert.equal(f.state.limits.hold,true)
  assert.deepEqual(f.state.choices,[])
})

test('a saved or stated vegetarian diet prompts for an alternative to chicken',async()=>{
  for (const stated of [false,true]) {
    const f=fixture(1)
    if (stated) await f.send("I'm vegetarian")
    const events=await f.send('I want chicken biryani',preview)
    assert.match(reply(events),/alternative/)
    assert.equal(reply(events).match(/\?/g)?.length,1)
    await f.send('yes')
    assert.equal(f.stats.placed,0)
    assert.deepEqual(f.argsFor('preview_order'),[])
  }
})

test('an unfamiliar positive preference cannot reopen search after an allergy',async()=>{
  const f=fixture()
  await f.send('avoid peanut',{tool:'view_cart'})
  assert.match(reply(await f.send('I like kottu',add)),/cross-contact/i)
  assert.deepEqual(f.argsFor('search_restaurants'),[])
  await f.send('food only')
  assert.deepEqual(f.argsFor('search_restaurants'),[])
  assert.deepEqual([...f.state.limits.allergens],['peanut'])
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

test('unsupported restrictions cannot be disguised as ordinary preferences',async()=>{
  for(const words of ['I like rice but I cannot eat sesame','I prefer mild food without tahini',"I don't like peanuts",'I like curry and I am allergic to sesame']){
    const f=fixture(1)
    await f.send(words,preview)
    await f.send('I prefer rice')
    await f.send('what do you recommend?',menu)
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.state.limits.hold,true,words)
    assert.deepEqual(f.argsFor('preview_order'),[])
    assert.equal(f.stats.placed,0)
  }
})

// Simulate the order reads from the same session, using distinct placement replies.
function customer(){
  const f=fixture()
  const orders=new Map<string,{dish_id:string,cancelled:boolean}>()
  const call=f.tools.call
  f.tools.call=async(name,args)=>{
    const item=[...f.cart.keys()][0]
    const result=await call(name,args)
    if (name==='place_order'&&!result.isError) {
      const id='order-'+f.stats.placed
      orders.set(id,{dish_id:item,cancelled:false})
      return {isError:false,data:{...result.data as object,order_id:id}}
    }
    if (name==='track_order') {
      const id=String(args.order_id), order=orders.get(id)
      if (!order) return {isError:true,data:{}}
      return {isError:false,data:{order_id:id,restaurant_id:'R001',status:order.cancelled?'CANCELLED':'PLACED',
        cancelled_at:order.cancelled?'earlier':null,items:[{dish_id:order.dish_id}],cancellable:true}}
    }
    if (name==='cancel_order') {
      const order=orders.get(String(args.order_id))
      assert.ok(order)
      order.cancelled=true
      return {isError:false,data:{order_id:args.order_id,status:'CANCELLED'}}
    }
    return result
  }
  async function buy(dish:string,q=1) {
    const before=f.stats.placed
    await f.send('show menu',menu)
    await f.send('add '+q+' '+dish,{...add,quantity:q})
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.stats.placed,before+1)
  }
  return {f,orders,buy}
}

test('a usual requires distinct verified orders, counts orders not portions and never auto-adds',async()=>{
  const {f,buy}=customer()
  await f.send('use order history')
  await buy('D0001')
  assert.match(reply(await f.send('my usual',add)),/clear repeat/)
  await buy('D0002',5)
  assert.deepEqual(ids(await f.send('what do I usually order?')),[])
  await buy('D0001')
  const events=await f.send('what do I order most?',add)
  assert.match(reply(events),/D0001.*2 orders/)
  assert.deepEqual(ids(events),['D0001'])
  assert.equal(events.filter(e=>e.type==='trace'&&e.tool==='track_order'&&e.status==='ok').length,3)
  assert.deepEqual(ids(await f.send('any suggestions?')),['D0001'])
  await f.send('yes')
  assert.equal(f.cart.size,0)
  assert.equal(f.stats.placed,3)
  assert.equal(f.inputs.some(input=>JSON.stringify(input).includes('order-')),false)
  const separate=customer()
  assert.deepEqual(ids(await separate.f.send('my usual')),[])
  assert.deepEqual(separate.f.argsFor('track_order'),[])
})

test('cancelled orders and failures to verify history never establish a favorite',async()=>{
  const {f,buy,orders}=customer()
  await f.send('use order history')
  await buy('D0001')
  await buy('D0001')
  orders.get('order-1')!.cancelled=true
  assert.deepEqual(ids(await f.send('my usual')),[])
  orders.delete('order-1')
  assert.deepEqual(ids(await f.send('my usual')),[])
  assert.deepEqual(f.state.choices,[])
  await f.send('cancel it',{tool:'request_cancel'})
  await f.send('yes')
  assert.deepEqual(f.state.recentOrders,['order-1'])
})

test('tied repeats need clarification and the query window is limited to five placements',async()=>{
  const {f,buy}=customer()
  await f.send('use order history')
  for (const dish of ['D0001','D0001','D0002','D0002']) await buy(dish)
  const tied=await f.send('my usual')
  assert.deepEqual(ids(tied),[])
  assert.equal(reply(tied).match(/\?/g)?.length,1)
  await buy('D0001')
  await buy('D0002')
  assert.deepEqual(ids(await f.send('my usual')),['D0002'])
  assert.deepEqual(f.argsFor('track_order').slice(4),[2,3,4,5,6].map(n=>({order_id:'order-'+n})))
})

test('a current preference wins over a frequent dish and updates remain per session',async()=>{
  const {f,buy}=customer()
  await f.send('use order history')
  await buy('D0001')
  await buy('D0001')
  await f.send('I like rice')
  assert.deepEqual(ids(await f.send('my usual')),[])
  await f.send("I don't like curry")
  assert.deepEqual(ids(await f.send('what should I order?')),['D0002'])
  assert.deepEqual(ids(await fixture().send('show menu',menu)),['D0001','D0002'])
})

test('history respects new restrictions, changed menu, saved diet, price and unavailable checkout',async()=>{
  for(const condition of ['peanut','diet','price','unknown','disabled','gone']){
    const {f,buy}=customer()
    await f.send('use order history')
    await buy('D0001')
    await buy('D0001')
    if (condition==='peanut') await f.send('I cannot eat peanuts',{tool:'view_cart'})
    if (condition==='diet') f.dishes[0].veg_type='nonveg'
    if (condition==='price') await f.send('under 500',{tool:'view_cart'})
    if (condition==='unknown') await f.send('avoid sesame',{tool:'view_cart'})
    if (condition==='disabled') f.tools.checkout=false
    if (condition==='gone') f.dishes.shift()
    assert.deepEqual(ids(await f.send('order my usual',add)),[],condition)
    assert.equal(f.cart.size,0)
    assert.equal(f.stats.placed,2)
  }
})

test('history starts off, does not backfill and can be cleared without cancelling orders',async()=>{
  const {f,buy}=customer()
  await buy('D0002')
  await buy('D0002')
  assert.deepEqual(f.state.recentOrders,[])
  assert.match(reply(await f.send('my usual')),/history is off/)
  assert.match(reply(await f.send('use order history?')),/is off/)
  await f.send('yes')
  assert.equal(f.state.useHistory,false)
  await f.send('use order history')
  assert.deepEqual(ids(await f.send('my usual')),[])
  await buy('D0002')
  await buy('D0002')
  assert.deepEqual(ids(await f.send('my usual')),['D0002'])
  await f.send('stop using order history',add)
  assert.deepEqual(f.state.recentOrders,[])
  assert.deepEqual(f.state.choices,[])
  assert.equal(f.state.lastOrder,'order-4')
  await f.send('use order history')
  assert.deepEqual(ids(await f.send('my usual')),[])
  assert.equal(f.stats.placed,4)
})

test('cold suggestions filter eligibility, current cart and spending limit before ranking',async()=>{
  const f=fixture(1)
  const call=f.tools.call
  f.tools.call=async(name,args)=>{
    if (name==='search_restaurants') return {isError:false,data:{active_restrictions:{diet:'veg',allergens:[],unrecognized_allergens:[]},restaurants:[
      {id:'R002',is_open:true,top_dishes:[{...f.dishes[1],id:'D0003'}]},
      {id:'R001',is_open:true,top_dishes:[{...f.dishes[1],id:'D0004',allowed:false},...f.dishes]},
    ]}}
    return call(name,args)
  }
  await f.send('under 1300',{tool:'view_cart'})
  const events=await f.send('what do you recommend?',preview)
  assert.deepEqual(ids(events),['D0002'])
  assert.doesNotMatch(reply(events),/often|usual|favorite/)
  assert.deepEqual(f.argsFor('track_order'),[])
  assert.deepEqual(f.argsFor('preview_order'),[])
})

test('resets preserve safety limits and invalidate approvals even while on hold',async()=>{
  const f=fixture(1)
  await f.send('use order history')
  await f.send('I like rice')
  await f.send('checkout',preview)
  assert.ok(f.state.pending)
  await f.send('reset tastes')
  await f.send('yes')
  assert.equal(f.stats.placed,0)
  assert.equal(f.state.tastes.like,undefined)
  assert.equal(f.state.useHistory,true)
  await f.send('avoid peanuts and sesame',{tool:'view_cart'})
  await f.send('stop using order history')
  await f.send('reset tastes')
  assert.equal(f.state.useHistory,false)
  assert.equal(f.state.limits.hold,true)
  assert.equal(f.state.limits.allergens.has('peanut'),true)
  await f.send('checkout',preview)
  await f.send('yes')
  assert.equal(f.stats.placed,0)
})
