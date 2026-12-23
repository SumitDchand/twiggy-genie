import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makePreview } from './preview/handler.ts'

const origin = 'http://127.0.0.1:4173'
const profile = {diet:'veg',city:'Bengaluru',allergens:[],budget:500}

test('preview gates each of the four calls, rejects missing and swapped auth, preserves owner state', async () => {
  const app = makePreview(origin)
  const send = (path:string,body:unknown,token='',from=origin) => app(new Request(origin+path,{
    method:'POST', headers:{origin:from,authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),
  }))
  const start = await app(new Request(origin+'/'))
  assert.equal(start.status,200)
  assert.match(await start.text(),/Twiggy Genie/)
  assert.equal((await send('/profile',profile,'','https://example.org')).status,403)
  assert.equal((await send('/call',{name:'view_cart'})).status,401)
  assert.equal((await send('/profile',{...profile,allergens:undefined})).status,400)
  const a = (await (await send('/profile',profile)).json()).token
  const b = (await (await send('/profile',{...profile,allergens:['peanut']})).json()).token
  const call = async (name:string,args:unknown,token=a) => {
    const r = await send('/call',{name,args},token)
    assert.equal(r.status,200)
    return (await r.json()).structuredContent
  }
  assert.ok((await call('search_restaurants',{query:'Mysore Masala Dosa'})).restaurants.length)
  assert.equal((await call('get_menu',{restaurant_id:'R001'})).dishes.length,25)
  assert.equal((await call('add_to_cart',{dish_id:'D0001'})).total,343)
  assert.equal((await call('add_to_cart',{dish_id:'D0010'},b)).error.code,'ALLERGEN_CONFLICT')
  assert.equal((await call('view_cart',{},b)).total,0)
  assert.equal((await call('view_cart',{})).total,343)
  assert.equal((await send('/call',{name:'place_order'},a)).status,400)
  assert.equal((await app(new Request(origin+'/api/eval/token'))).status,404)
})
