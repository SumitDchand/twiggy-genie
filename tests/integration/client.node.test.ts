// Exercise local rendering logic with fake DOM elements. No layout or browser assertions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { makePreview } from './preview/handler.ts'

async function kitchen(allergens='') {
  const origin = 'http://127.0.0.1:4173'
  const handle = makePreview(origin)
  const calls:{name:string,args:Record<string,unknown>}[]=[]
  const actions = new Map<string,(event:object)=>void>()
  const elements = new Map<string,ReturnType<typeof element>>()
  function element(id:string) {
    return {
      id, fields:{} as Record<string,string>, innerHTML:'',textContent:'',hidden:false,inert:false,
      getAttribute(name:string) {return name==='id'?id:null},
      children:[] as unknown[],
      addEventListener(name:string,fn:(event:object)=>void) { actions.set(name,fn) },
      scrollIntoView() {}, reset() {}, replaceChildren(){this.innerHTML=''},
      prepend(item:unknown){this.children.unshift(item)},
      lastChild:{remove(){}},
    }
  }
  const html = readFileSync(new URL('./preview/index.html',import.meta.url),'utf8')
  for (const [,id] of html.matchAll(/id="([^"]+)"/g)) elements.set(id,element(id))
  const get = (id:string)=>elements.get(id)!
  const profile = get('profile')
  profile.fields = {city:'Bengaluru',allergens,diet:'veg',budget:'500'}
  const source = readFileSync(new URL('./preview/client.js',import.meta.url),'utf8')
  await runInNewContext(source,{
    window:{confirm:()=>true, innerWidth:1080},
    document:{...element('document'),getElementById:get,createElement:element,querySelectorAll:()=>[]},
    FormData:class extends Map<string,string> {
      constructor(form:ReturnType<typeof element>) { super(Object.entries(form.fields)) }
    },
    fetch:(path:string,opt:RequestInit)=>{
      if (path==='/call') calls.push(JSON.parse(String(opt.body)))
      return handle(new Request(origin+path,{...opt,headers:{...opt.headers,origin}}))
    },
  })
  const act = async (name:string,event:object)=>{
    actions.get(name)!(event)
    await new Promise(resolve=>setImmediate(resolve))
    assert.ok(!profile.inert)
  }
  const click = (dataset:object)=>act('click',{target:{closest:()=>({dataset})}})
  const submit = (target:object=profile)=>act('submit',{target,preventDefault(){}})
  return {get,profile,act,click,submit,element,calls}
}

test('restaurant lookup submits the named id input even when it shadows form.id',async()=>{
  // R46: an unrecognised label is what pauses recommendations now (a recognised allergy follows the menu-tag rule).
  const {get,element,submit,calls}=await kitchen('sesame')
  const results=get('results')
  assert.match(results.innerHTML,/<form id="lookup">[\s\S]*?<input name="id"/)
  assert.doesNotMatch(results.innerHTML,/data-menu=/)
  const cart=get('cart').innerHTML
  // HTMLFormElement exposes its named control as .id, while the attribute stays "lookup".
  const lookup=async(value:string)=>{
    const input={name:'id',value}
    const form={...element('lookup'),id:input,fields:{[input.name]:input.value}}
    const start=calls.length
    await submit(form)
    assert.deepEqual(calls.slice(start),[{name:'get_menu',args:{restaurant_id:value}}])
    assert.equal(get('cart').innerHTML,cart)
  }
  await lookup('R001')
  assert.match(results.innerHTML,/Chaat Hub 1/)
  assert.match(results.innerHTML,/D0001/)
  assert.doesNotMatch(results.innerHTML,/data-add=/)
  await submit(get('search'))
  assert.equal(calls.at(-1)?.name,'search_restaurants')
  assert.match(results.innerHTML,/<form id="lookup">/)
  await lookup('R999')
  assert.match(get('notice').textContent,/R999 not found/)
  await lookup('r001')
  assert.match(results.innerHTML,/Chaat Hub 1/)
  assert.equal(get('notice').textContent,'')
})

test('client rendering, cart edits, changed profile hold and untrusted terms', async () => {
  const {get,profile,act,click,submit}=await kitchen()
  assert.match(get('results').innerHTML,/See all dishes/)
  await click({menu:'R001'})
  assert.match(get('results').innerHTML,/data-add="D0001"/)
  assert.doesNotMatch(get('results').innerHTML,/data-add="D0002"/)
  await click({add:'D0001'})
  assert.match(get('cart').innerHTML,/₹343/)
  assert.match(get('cart').innerHTML,/data-version="1"/)
  await click({set:'D0001',n:'2',version:'1'})
  assert.match(get('cart').innerHTML,/₹686/)
  await click({set:'D0001',n:'0',version:'1'})
  assert.match(get('notice').textContent,/cart changed/i)
  assert.match(get('cart').innerHTML,/₹686/)
  await click({set:'D0001',n:'0',version:'2'})
  assert.match(get('cart').innerHTML,/₹0/)
  profile.fields.allergens = 'sesame,'
  await act('input',{})
  assert.equal(get('workspace').hidden,true)
  await submit()
  assert.match(get('active').textContent,/Check the test profile/)
  profile.fields.allergens = 'sesame,<b>untrusted</b>'
  await submit()
  assert.equal(get('workspace').hidden,false)
  assert.match(get('notice').textContent,/cannot be checked/)
  await click({menu:'R001'})
  assert.doesNotMatch(get('results').innerHTML,/data-add=|<b>untrusted/)
  assert.match(get('results').innerHTML,/cannot evaluate/)
})
