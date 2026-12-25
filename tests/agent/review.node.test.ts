// Claude R9 reproductions, scripted model and memory tools only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture,menu,add,preview} from './fixture.ts'

for (const [words,quantity] of [['add D0002',50],['add rice',5],['second',7]] as const) {
  test('R9-1 never accept an invented quantity for '+words,async()=>{
    const f=fixture()
    await f.send('show menu',menu)
    await f.send(words,{...add,quantity})
    assert.deepEqual(f.argsFor('add_to_cart'),[])
  })
}

test('R9-2 make it two cannot become five or an addition',async()=>{
  for (const mode of ['set','add'] as const) {
    const f=fixture(1)
    await f.send('show menu',menu)
    await f.send('make it two',{...add,mode,quantity:5})
    assert.deepEqual(f.argsFor('add_to_cart'),[])
  }
})

test('R9-3 quantity question keeps the explicitly selected dish',async()=>{
  const f=fixture()
  await f.send('show menu',menu)
  await f.send('add curry',{tool:'clarify',slot:'quantity'})
  await f.send('2',{...add,quantity:2})
  assert.deepEqual([...f.cart],[['D0001',2]])
})

test('a quantity reply cannot be redirected by a proposed ID or survive an interruption',async()=>{
  for (const interrupt of [true,false]) {
    const f=fixture()
    await f.send('show menu',menu)
    await f.send('add curry',{tool:'clarify',slot:'quantity'})
    if (interrupt) await f.send('view cart',{tool:'view_cart'})
    await f.send('2',{...add,quantity:2,dish_id:'D0002'})
    assert.deepEqual(f.argsFor('add_to_cart'),[])
  }
})

for (const words of ["I'm allergic to peanuts",'im allergic to peanuts','I have a peanut allergy']) {
  test('R9-4 '+words,async()=>{
    for (const pending of [false,true]) {
      const f=fixture(1)
      if (pending) await f.send('find me kottu')
      await f.send(words,{tool:'view_cart'})
      assert.deepEqual(f.state.limits.covered,['peanut'])
      assert.equal(f.state.limits.hold,false)
      await f.send('show menu',menu)
      assert.deepEqual(f.state.choices.map(c=>c.id),['D0002'],'the peanut-tagged D0001 is left out')
      await f.send('checkout',preview)
      await f.send('yes')
      assert.equal(f.argsFor('preview_order').length,0)
      assert.equal(f.stats.placed,0)
    }
  })
}

for (const [words,max] of [['I want biryani under 30 minutes',29],['show dishes under 30 mins',29],['dinner under 2 hours',119]] as const) {
  test('R9-5 '+words,async()=>{
    const f=fixture()
    await f.send(words,{tool:'search_restaurants',args:{}})
    assert.equal(f.state.limits.cap,undefined)
    assert.equal(f.state.limits.hold,false)
    assert.deepEqual(f.argsFor('search_restaurants'),[{max_eta_minutes:max}])
  })
}

test('R9-6 a new restriction invalidates old comparisons and a previous preview',async()=>{
  const f=fixture(1)
  f.dishes[0].price=100
  await f.send('show menu',menu)
  await f.send('checkout',preview)
  assert.ok(f.state.pending)
  await f.send('no peanuts',{tool:'view_cart'})
  const answer=await f.send('which is the cheapest?',add)
  assert.doesNotMatch(JSON.stringify(answer.filter(e=>e.type==='text')),/D0001/)
  await f.send('yes')
  assert.equal(f.stats.placed,0)
})

test('R9-7 negating a diet cannot assert it or relax earlier restrictions',async()=>{
  const f=fixture()
  await f.send('i am not vegetarian',{tool:'view_cart'})
  assert.equal(f.state.limits.diets.has('veg'),false)
  const g=fixture()
  await g.send('I am vegetarian',{tool:'view_cart'})
  await g.send('I am not vegetarian',{tool:'view_cart'})
  assert.equal(g.state.limits.diets.has('veg'),true)
})

test('allergy contractions with unknown ingredients still block ordering',async()=>{
  for (const phrase of ["I'm allergic to peanuts and sesame",'I have a sesame allergy','im allergic to nuts']) {
    const f=fixture(1)
    await f.send(phrase,{tool:'view_cart'})
    await f.send('food only')
    await f.send('checkout',preview)
    await f.send('yes')
    assert.equal(f.state.limits.hold,true)
    assert.deepEqual(f.argsFor('preview_order'),[])
    assert.equal(f.stats.placed,0)
  }
})
