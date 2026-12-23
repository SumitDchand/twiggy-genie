import assert from 'node:assert/strict'
import { once } from 'node:events'
import { previewServer } from './server.ts'

const server = previewServer()
server.listen(0,'127.0.0.1')
await once(server,'listening')
try {
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const base = 'http://127.0.0.1:'+addr.port
  for (const path of ['/','/style.css','/client.js']) {
    const r = await fetch(base+path)
    assert.equal(r.status,200)
    assert.ok((await r.text()).length>0)
  }
  const post = async (path:string,body:unknown,key='')=>fetch(base+path,{
    method:'POST',headers:{Origin:base,Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify(body),
  })
  const start = async (allergens:string[]) => (await (await post('/profile',{
    diet:'veg',allergens,budget:500,city:'Bengaluru',
  })).json()).token
  const a = await start([])
  const b = await start(['sesame'])
  const call = async (name:string,args:object,key=a)=>(await (await post('/call',{name,args},key)).json()).structuredContent
  assert.equal((await post('/call',{})).status,401)
  assert.equal((await post('/profile',{city:'a'.repeat(17000)})).status,413)
  const hits = await call('search_restaurants',{query:'Chaat Hub 1'})
  assert.ok(hits.restaurants.some((r:{id:string})=>r.id==='R001'))
  assert.equal((await call('get_menu',{restaurant_id:'R001'})).dishes.length,25)
  let version = (await call('view_cart',{})).version
  for (const [quantity,total] of [[1,343],[2,686],[0,0]]) {
    const cart = await call('add_to_cart',{dish_id:'D0001',mode:'set',quantity,expected_version:version})
    version = cart.version
    assert.equal(cart.total,total)
    assert.equal((await call('view_cart',{})).total,total)
    assert.equal((await call('view_cart',{},b)).total,0)
  }
  assert.equal((await call('search_restaurants',{},b)).reason,'UNSUPPORTED_ALLERGEN')
  assert.equal((await call('add_to_cart',{dish_id:'D0001'},b)).error.code,'UNSUPPORTED_ALLERGEN')
  console.log('Preview HTTP OK · isolated carts · ₹343 → ₹686 → ₹0 · unsupported allergen held')
} finally {
  server.close()
}
