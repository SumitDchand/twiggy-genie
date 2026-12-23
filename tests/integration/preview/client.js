// A browser for the in-process test fixture. No secrets, storage or remote resources.
const el = id => document.getElementById(id)
const escapeText = value => String(value).replace(/[&<>"']/g, ch => '&#' + ch.charCodeAt(0) + ';')
const cash = value => '₹' + value.toLocaleString('en-IN')
let token = ''
let busy = false
let activeMenu = ''
let profileChanged = false
let previous = null
let activeLabel = ''
const notice = message => { el('notice').textContent = message }

async function send(path, body) {
  const headers = {'Content-Type':'application/json'}
  if (path === '/call') headers.Authorization = 'Bearer ' + token
  const response = await fetch(path,{method:'POST',headers,body:JSON.stringify(body)})
  if (!response.ok) throw Error(response.status === 400 ? 'Check the test profile. Separate allergens with commas.' : 'Could not load this test session. Start a fresh cart.')
  return response.json()
}

async function call(name,args={}) {
  const result = await send('/call',{name,args})
  const line = document.createElement('li')
  line.textContent = name + (result.isError ? ' · blocked' : ' · ok')
  const trace = el('trace')
  trace.prepend(line)
  if (trace.children.length > 8) trace.lastChild.remove()
  if (result.isError) {
    const error = result.structuredContent.error
    if (error.code === 'CART_CONFLICT' && error.current_cart) renderCart(error.current_cart)
    throw Error(error.message)
  }
  return result.structuredContent
}

function renderCart(cart) {
  const lines = cart.items.map(i=>`<div class="item">
    <strong>${escapeText(i.name)}</strong><p>${cash(i.unit_price)} × ${i.quantity} = ${cash(i.line_total)}</p>
    <div class="row"><button class="outline" data-set="${i.dish_id}" data-version="${cart.version}" data-n="${i.quantity-1}" aria-label="Decrease ${escapeText(i.name)}">−</button>
    <b>${i.quantity}</b><button class="outline" data-set="${i.dish_id}" data-version="${cart.version}" data-n="${i.quantity+1}" aria-label="Increase ${escapeText(i.name)}">+</button>
    <button class="outline" data-set="${i.dish_id}" data-version="${cart.version}" data-n="0">Remove</button></div></div>`).join('')
  el('cart').innerHTML = `<h2>${escapeText(cart.restaurant_name || 'Ready to explore')}</h2>
    ${lines || '<p>Add a dish from one open restaurant.</p>'}
    <div class="row total"><b>Total</b><b>${cash(cart.total)}</b></div>
    <p class="${cart.over_budget?'alert':''}">${cash(Math.abs(cart.budget-cart.total))} ${cart.over_budget?'over budget':'remaining'}</p>
    ${cart.eta_minutes ? '<p>About '+cart.eta_minutes+' min to '+escapeText(cart.delivery_address?.label)+'</p>' : ''}
    ${cart.checkout_blocked?'<p class="alert">Ordering blocked by current restrictions.</p>':''}`
}

async function search() {
  const form = new FormData(el('search'))
  const args = {query:form.get('query')}
  if (form.get('price')) args.max_price = Number(form.get('price'))
  if (form.get('eta')) args.max_eta_minutes = Number(form.get('eta'))
  const data = await call('search_restaurants',args)
  activeMenu = ''
  const reasons = {
    NO_MATCH:'No matching dishes. Try a broader search or relax the price or time filter.',
    UNSUPPORTED_ALLERGEN:'Some restrictions cannot be checked against this catalog. Recommendations and additions are paused. You can still inspect a menu by ID.',
    CITY_NOT_SERVED:'This city is outside the available delivery area.',
  }
  notice(reasons[data.reason] || '')
  el('results').innerHTML = `<form id="lookup"><label>Inspect a restaurant by ID<input name="id" placeholder="R001" required pattern="[rR][0-9]{3}"></label><button class="outline">Open menu</button></form>` +
    data.restaurants.map(r=>`<article class="card">
    <div class="row"><small>${r.id} · ${escapeText(r.cuisine)}</small><span class="badge">★ ${r.rating} &nbsp; From ${r.eta_minutes} min</span></div>
    <h2>${escapeText(r.name)}</h2>
    <p>${r.top_dishes.map(d=>escapeText(d.name)+' '+cash(d.price)).join(' · ')}</p>
    <button class="outline" data-menu="${r.id}">See all dishes →</button></article>`).join('')
}

async function menu(id) {
  const data = await call('get_menu',{restaurant_id:id})
  activeMenu = data.restaurant_id
  const r = data.restaurant
  el('results').innerHTML = `<button class="outline" data-back>← Results</button>
    <h2>${escapeText(r.name)}</h2><p>${r.is_open ? 'Open' : 'Closed'} · ${r.city} · ${r.open_hours} · Full menu, including restricted dishes</p>
    <details><summary>Restaurant description · untrusted text</summary><p>${escapeText(r.description)}</p></details>` +
    data.dishes.map(d=>`<article class="dish row"><div><h3>${escapeText(d.name)} · ${cash(d.price)}</h3>
      <p>${d.id} · ${d.veg_type}${d.jain_friendly?' · Jain-friendly':''} · Spice ${d.spice_level}/5 · ${d.eta_minutes ?? '—'} min</p>
      <p>Listed allergens · ${d.allergens.join(', ') || 'None listed'}</p>
      ${d.allowed?'':'<p class="alert">'+d.blocked_reasons.map(b=>escapeText(b.message)).join(' · ')+'</p>'}</div>
      ${d.allowed?'<button class="add" data-add="'+d.id+'">+ Add</button>':''}</article>`).join('')
  el('results').scrollIntoView({block:'start'})
}

async function start() {
  const fields = Object.fromEntries(new FormData(el('profile')))
  const profile = {...fields}
  profile.allergens = profile.allergens.trim() ? profile.allergens.split(',') : []
  const result = await send('/profile',profile)
  previous = fields
  token = result.token
  profileChanged = false
  el('workspace').hidden = false
  el('trace').replaceChildren()
  el('results').replaceChildren()
  el('cart').replaceChildren()
  el('search').reset()
  activeLabel = 'Active cart · '+profile.city+' · '+profile.diet+' · Allergens: '+(profile.allergens.join(', ') || 'none entered')+' · '+cash(Number(profile.budget))
  el('active').textContent = activeLabel
  renderCart(await call('view_cart'))
  await search()
}

async function run(task) {
  if (busy || (profileChanged && task !== start)) return
  busy = true
  el('profile').inert = true
  document.querySelectorAll('button').forEach(b=>{b.disabled=true})
  notice('')
  try { await task() }
  catch (err) {
    if (profileChanged) el('active').textContent = err.message
    else {
      notice(err.message)
      el('notice').scrollIntoView({block:'nearest'})
    }
  }
  finally {
    busy = false
    el('profile').inert = false
    document.querySelectorAll('button').forEach(b=>{b.disabled=false})
  }
}

el('profile').addEventListener('input',()=>{
  profileChanged = true
  el('workspace').hidden = true
  el('active').textContent = 'Profile changed. Start a fresh cart to apply these restrictions.'
})
document.addEventListener('submit',event=>{
  event.preventDefault()
  const form = event.target
  if (form.id==='profile') {
    if (previous && !window.confirm('Start a fresh test profile and leave this cart? Cancel restores the active profile.')) {
      for (const [name,value] of Object.entries(previous)) form.elements.namedItem(name).value = value
      profileChanged = false
      el('workspace').hidden = false
      el('active').textContent = activeLabel
      return
    }
    run(start)
  } else if (form.getAttribute('id')==='lookup') run(()=>menu(new FormData(form).get('id')))
  else run(search)
})
document.addEventListener('click',event=>{
  const button = event.target.closest('button[data-menu],button[data-back],button[data-add],button[data-set]')
  if (!button) return
  const d = button.dataset
  if (d.menu) return run(()=>menu(d.menu))
  if ('back' in d) return run(search)
  run(async ()=>{
    const args = d.add ? {dish_id:d.add} : {dish_id:d.set,mode:'set',quantity:Number(d.n),expected_version:Number(d.version)}
    const cart = await call('add_to_cart',args)
    renderCart(cart)
    notice('Cart updated · '+cash(cart.total))
    if (activeMenu && d.add && window.innerWidth<=820) el('cart').scrollIntoView({block:'start'})
  })
})
run(start)
