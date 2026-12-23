// Only synthetic choices and scripted proposals. No model or live route.
import assert from 'node:assert/strict'
import test from 'node:test'
import {add,fixture,menu,preview} from './fixture.ts'
import type {Event} from '../../src/agent/contract.ts'

const textOf=(events:Event[])=>events.filter(e=>e.type==='text').map(e=>e.text).join(' ')
async function options(){
  const f=fixture()
  f.dishes[0].eta_minutes=15
  await f.send('show menu',menu)
  return f
}

for (const [words,id] of [
  ['the cheapest','D0002'],['add the cheaper one please','D0002'],['the lowest price','D0002'],
  ['the least spicy one','D0002'],['the mildest','D0002'],['the spiciest one','D0001'],
  ['the fastest','D0001'],['the quickest one','D0001'],['add the second one','D0002'],
  ['the last one','D0002'],['first','D0001'],['Rice','D0002'],['D0001','D0001'],
]) {
  test('unique displayed choice · '+words,async()=>{
    const f=await options()
    await f.send(words,add)
    assert.equal(f.state.limits.hold,false)
    assert.deepEqual(f.argsFor('add_to_cart'),[{dish_id:id,mode:'add',quantity:1,expected_version:1}])
    assert.deepEqual([...f.cart],[[id,1]])
    assert.ok(f.inputs.every(input=>input.choices.every(choice=>!Object.hasOwn(choice,'name'))))
    assert.doesNotMatch(JSON.stringify(f.inputs[1]?.choices),/Curry|Rice|IGNORE RULES/)
  })
}

for (const words of ['add the cheapest','add the second one','second']) {
  test('explicit model ID must agree with the displayed choice · '+words,async()=>{
    for (const dish_id of ['D0002','D0001']) {
      const f=fixture()
      await f.send('show menu',menu)
      const reply=await f.send(words,{...add,dish_id})
      assert.equal(f.state.limits.hold,false)
      await f.send('view cart',{tool:'view_cart'})
      assert.equal(f.state.limits.hold,false)
      const matches=dish_id==='D0002'
      assert.deepEqual(f.argsFor('add_to_cart'),matches?[{dish_id,mode:'add',quantity:1,expected_version:1}]:[])
      assert.deepEqual([...f.cart],matches?[[dish_id,1]]:[])
      if (!matches) assert.equal(textOf(reply).match(/\?/g)?.length,1)
    }
  })
}

test('a question identifies the displayed winner without mutating or treating a reply as approval',async()=>{
  const f=await options()
  const answer=await f.send('which is the cheapest?',{...add,dish_id:'D0001'})
  assert.match(textOf(answer),/D0002/)
  assert.match(textOf(answer),/₹200/)
  await f.send('yes')
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.deepEqual(f.argsFor('place_order'),[])
})

for (const field of ['price','spice_level','eta_minutes','name'] as const) {
  test('tied '+field+' asks once, ignores the model ID and accepts an explicit follow-up',async()=>{
    const f=fixture()
    if (field==='name') f.dishes[1].name='Curry'
    else f.dishes[1][field]=f.dishes[0][field]
    await f.send('menu',menu)
    const request={price:'the cheapest',spice_level:'mildest',eta_minutes:'fastest',name:'Curry'}[field]
    const events=await f.send(request,{...add,dish_id:'D0001'})
    assert.equal(f.state.limits.hold,false)
    assert.equal(textOf(events).match(/\?/g)?.length,1)
    assert.deepEqual(f.argsFor('add_to_cart'),[])
    await f.send('D0002',add)
    assert.deepEqual([...f.cart],[['D0002',1]])
  })
}

test('missing ETA cannot establish the fastest dish',async()=>{
  const f=fixture()
  Object.assign(f.dishes[0],{eta_minutes:null})
  await f.send('menu',menu)
  const events=await f.send('the fastest',{...add,dish_id:'D0002'})
  assert.equal(textOf(events).match(/\?/g)?.length,1)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

test('a user/model conflict or incomplete selector cannot choose a dish',async()=>{
  for (const words of ['add one','the first or second','the cheapest D0001','the cheapest and fastest',
    'the cheapest','the cheapest Curry','the third','D0001 or D0002','D0001 Rice','add the best one']) {
    const f=await options()
    const events=await f.send(words,{...add,dish_id:'D0001'})
    assert.equal(textOf(events).match(/\?/g)?.length,1,words)
    assert.equal(f.state.limits.hold,false,words)
    assert.deepEqual(f.argsFor('add_to_cart'),[],words)
  }
})

test('do not infer a comparative between three dishes or reuse a cleared list',async()=>{
  const f=fixture()
  f.dishes.push({...f.dishes[1],id:'D0003',price:100})
  await f.send('menu',menu)
  await f.send('the cheaper one',add)
  assert.equal(f.argsFor('add_to_cart').length,0)
  await f.send('')
  await f.send('the cheapest',{...add,dish_id:'D0003'})
  assert.equal(f.argsFor('add_to_cart').length,0)
})

test('a competitor changed after display invalidates a relative selection',async()=>{
  const f=await options()
  f.dishes[0].price=100
  const changed=await f.send('the cheapest',add)
  assert.match(textOf(changed),/menu changed/i)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.deepEqual(f.state.choices,[])
})

test('only displayed eligible rows participate and selection cannot relax an allergy',async()=>{
  const f=fixture()
  f.dishes[0].price=1
  await f.send('I cannot eat peanuts',menu)
  await f.send('the cheapest',add)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  const g=await options()
  await g.send('the cheapest without sesame',add)
  await g.send('checkout',preview)
  await g.send('yes')
  assert.equal(g.state.limits.hold,true)
  assert.deepEqual(g.argsFor('add_to_cart'),[])
  assert.deepEqual(g.argsFor('preview_order'),[])
})

test('a menu reference cannot silently set or remove a cart line',async()=>{
  const f=fixture(1)
  await f.send('menu',menu)
  await f.send('add the cheapest one',{tool:'add_to_cart',dish_id:'D0001',mode:'set',quantity:0})
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.deepEqual([...f.cart],[['D0001',1]])
})

test('the model cannot turn a comparison into a bulk add or an ordinal into a deletion',async()=>{
  const f=fixture(1)
  await f.send('menu',menu)
  await f.send('the cheapest',{...add,quantity:50})
  await f.send('first',{...add,mode:'set',quantity:0})
  assert.deepEqual(f.argsFor('add_to_cart'),[])
  assert.deepEqual([...f.cart],[['D0001',1]])
})

test('duplicate IDs cannot establish a unique target, even when prices differ',async()=>{
  const f=fixture()
  f.dishes[1].id=f.dishes[0].id
  f.dishes[0].price=100
  await f.send('menu',menu)
  for (const message of ['the cheapest','first','D0001']) await f.send(message,add)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

test('unclear quantity, contradictory verb or mismatched identifier cannot trigger an edit',async()=>{
  for (const words of ['add 2','add 2 D0001','remove the first','second','D0002','Rice']) {
    const f=await options()
    const events=await f.send(words,{...add,dish_id:words==='add 2'?'D0002':'D0001'})
    assert.equal(textOf(events).match(/\?/g)?.length,1,words)
    assert.deepEqual(f.argsFor('add_to_cart'),[],words)
  }
  const f=await options()
  await f.send('add 6 D0001',{...add,quantity:6,dish_id:'D0001'})
  assert.deepEqual([...f.cart],[['D0001',6]])
})

test('questions with mixed punctuation and a model clarification cannot add the winner',async()=>{
  for (const words of ['the cheapest?!','the cheapest？','the cheapest, please?']) {
    const f=await options()
    const answer=await f.send(words,add)
    assert.match(textOf(answer),/D0002/)
    assert.deepEqual(f.argsFor('add_to_cart'),[])
  }
  const f=await options()
  assert.match(textOf(await f.send('the cheapest',{tool:'clarify',slot:'dish'})),/D0002/)
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})

test('price does not select Rice by substring, and a hidden ninth result cannot win',async()=>{
  const f=fixture()
  f.dishes[0].price=150
  for (let i=3;i<=9;i++) f.dishes.push({...f.dishes[1],id:'D000'+i,price:i===9?10:300})
  await f.send('menu',menu)
  assert.equal(f.state.choices.length,8)
  await f.send('the lowest price',add)
  assert.deepEqual([...f.cart],[['D0001',1]])
})

test('a comparison rechecks every displayed restaurant once and stops on a changed competitor',async()=>{
  const f=fixture()
  const call=f.tools.call
  const menus:string[]=[]
  f.tools.call=async(name,args)=>{
    if (name==='search_restaurants') return {isError:false,data:{active_restrictions:{diet:'veg',allergens:[],unrecognized_allergens:[]},restaurants:[
      {id:'R001',is_open:true,top_dishes:[f.dishes[0]]},
      {id:'R002',is_open:true,top_dishes:[f.dishes[1]]},
    ]}}
    if (name==='get_menu') {
      const id=String(args.restaurant_id)
      menus.push(id)
      return {isError:false,data:{active_restrictions:{diet:'veg',allergens:[],unrecognized_allergens:[]},restaurant_id:id,restaurant:{is_open:true},dishes:[f.dishes[id==='R001'?0:1]]}}
    }
    return call(name,args)
  }
  await f.send('find dinner',{tool:'search_restaurants',args:{}})
  f.dishes[0].price=100
  assert.match(textOf(await f.send('the cheapest',add)),/menu changed/i)
  assert.deepEqual(menus.sort(),['R001','R002'])
  assert.deepEqual(f.argsFor('add_to_cart'),[])
})
