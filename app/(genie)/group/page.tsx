'use client'

// R42 (bonus X3): the shared group-order page. Friends add dishes to the host's cart; the host places the order in
// Genie after the usual review and "yes". This page never places, confirms or cancels an order.
import Link from 'next/link'
import {useEffect, useState, useSyncExternalStore} from 'react'
import s from '../genie/genie.module.css'
import g from './group.module.css'
import {ThemeToggle} from '../../ThemeToggle.tsx'
import {Icon} from '../../icons.tsx'
import {closesIn, groupCall, groupToken, RETURN_KEY} from './link.ts'
import type {GroupView} from '../../../src/domain/group.ts'

const money = (n:number) => '₹' + n.toLocaleString('en-IN')
const labels:Record<string, string> = {veg:'Vegetarian', nonveg:'Non-vegetarian', egg:'Contains egg'}
const spiceWord = (n:number) => n <= 0 ? 'Not spicy' : n <= 2 ? 'Mild' : n === 3 ? 'Medium' : 'Spicy'
const NAME_KEY = 'twiggy-group-name'
const subscribe = (f:() => void) => { window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f) }

type State = {kind:'loading'} | {kind:'signedOut'} | {kind:'invalid', message:string} | {kind:'ready', view:GroupView}

export default function Group() {
  const token = useSyncExternalStore(subscribe, () => groupToken(window.location.hash), () => null)
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false)
  const [state, setState] = useState<State>({kind:'loading'})
  const [name, setName] = useState(() => typeof window === 'undefined' ? '' : localStorage.getItem(NAME_KEY) ?? '')
  const [note, setNote] = useState<{tone:'ok'|'warn', text:string}|null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [seenAt, setSeenAt] = useState(0)

  async function refresh(t:string) {
    const {status, data} = await groupCall<GroupView>({action:'view', token:t})
    if (status === 200) { setState({kind:'ready', view:data}); setSeenAt(Date.now()) }
    else if (status === 401) setState({kind:'signedOut'})
    else setState({kind:'invalid', message:data.message ?? 'This group link isn’t available.'})
  }
  useEffect(() => {
    if (!token) return
    let live = true
    const tick = () => { if (live && document.visibilityState === 'visible') void refresh(token) }
    tick()
    // Friends see each other's dishes within a few seconds; nothing is fetched while the tab is hidden.
    const id = setInterval(tick, 8000)
    document.addEventListener('visibilitychange', tick)
    return () => { live = false; clearInterval(id); document.removeEventListener('visibilitychange', tick) }
  }, [token])

  async function act(body:Record<string, unknown>, done:string) {
    if (!token) return
    setBusy(true); setNote(null)
    const {status, data} = await groupCall<GroupView>({...body, token})
    setBusy(false)
    if (status === 200) { setState({kind:'ready', view:data}); setNote({tone:'ok', text:done}) }
    else if (status === 401) setState({kind:'signedOut'})
    else setNote({tone:'warn', text:data.message ?? 'That didn’t work. Try again.'})
  }
  function add(id:string, dish:string) {
    const clean = name.trim()
    if (!clean) { setNote({tone:'warn', text:'Enter your name first, so the host knows who added what.'}); document.getElementById('group-name')?.focus(); return }
    localStorage.setItem(NAME_KEY, clean)
    void act({action:'add', dish_id:id, name:clean}, 'Added ' + dish + ' to the group order.')
  }
  async function closeGroup() {
    if (!window.confirm('Close this group link? Friends can no longer add dishes. Everything already in your cart stays.')) return
    setBusy(true)
    await groupCall({action:'close'})
    setBusy(false)
    if (token) await refresh(token)
  }
  function login() { if (token) sessionStorage.setItem(RETURN_KEY, '/group#' + token) }

  const view = state.kind === 'ready' ? state.view : null
  const until = view ? new Date(view.expiresAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : ''
  return <main className={s.page}>
    <header><Link href="/" className={s.brand}><span className={s.mark} aria-hidden="true"><Icon name="sparkles" size={16}/></span> <b className={s.name}>Twiggy Genie</b></Link>
      <div className={s.end}><nav aria-label="Main"><Link href="/genie">Genie</Link><Link href="/account">Delivery profile</Link></nav><ThemeToggle/></div></header>
    <div className={g.wrap}>
      {!hydrated || (token && state.kind === 'loading') ? <section className={g.panel} aria-busy="true"><p className={g.muted}>Opening the group order…</p></section>
      : !token ? <section className={g.panel}><h1>Group order</h1><p>This link is incomplete. Ask the host to share it again.</p><Link href="/genie" className={s.cta}>Open Genie</Link></section>
      : state.kind === 'signedOut' ? <section className={g.panel}><p className={s.label}><Icon name="users" size={13}/> Group order</p>
          <h1>You’re invited to a group order</h1>
          <p>Log in or sign up to see the menu and add your dishes. Your saved diet and allergies are checked for every dish you add.</p>
          <Link href="/account" className={s.cta} onClick={login}>Log in or sign up</Link></section>
      : state.kind === 'invalid' ? <section className={g.panel}><h1>Group order</h1><p role="alert">{state.message}</p><Link href="/genie" className={s.cta}>Open Genie</Link></section>
      : view && <>
        <section className={g.panel} aria-labelledby="group-title">
          <p className={s.label}><Icon name="users" size={13}/> Group order{view.isHost ? ' · you’re the host' : ''}</p>
          <h1 id="group-title">{view.restaurant}</h1>
          <p className={g.muted}>{view.open ? (seenAt ? closesIn(view.expiresAt, seenAt) + ' (open until ' + until + ')' : 'Open until ' + until)
            : 'This group order is closed: the host placed the order, closed the link, or it timed out.'} · {view.people === 1 ? '1 friend has added dishes' : view.people + ' friends have added dishes'}</p>
          <p>Dishes go into the host’s cart. Only the host can place the order, in Genie, after reviewing it and saying yes. Orders are simulated: nothing is cooked, delivered or charged.</p>
          {view.isHost ? <div className={g.share}>
              <label htmlFor="group-link">Share this link with friends</label>
              <div className={g.copyRow}><input id="group-link" readOnly value={typeof window === 'undefined' ? '' : window.location.href} onFocus={e => e.currentTarget.select()}/>
                <button type="button" onClick={() => { void navigator.clipboard?.writeText(window.location.href).then(() => setCopied(true)) }}><Icon name="copy" size={15}/>{copied ? 'Copied' : 'Copy'}</button></div>
              <div className={g.hostActions}><Link href="/genie" className={s.cta}>Review and order in Genie</Link>
                {view.open && <button type="button" className={s.ghost} disabled={busy} onClick={() => void closeGroup()}>Close link</button>}</div>
            </div>
            : view.open && <div className={g.nameRow}><label htmlFor="group-name">Your name (shown to the host)</label>
              <input id="group-name" value={name} maxLength={30} autoComplete="given-name" onChange={e => setName(e.target.value)} placeholder="For example, Asha"/></div>}
          {note && <p role={note.tone === 'warn' ? 'alert' : 'status'} className={note.tone === 'warn' ? s.warning : g.ok}>{note.text}</p>}
          <p className={g.small}>Allergen tags come from the menu and may be incomplete. A dish with no tags may still contain allergens, and tags can’t confirm kitchen cross-contact.</p>
          <h2 className={g.menuTitle}>Menu</h2>
          <ol className={s.choices + ' ' + g.menu}>{view.menu.map(d => <li key={d.id} data-dish={d.id}>
            <div className={s.dishTop}><strong>{d.name}</strong><span className={s.price + ' num'}>{money(d.price)}</span></div>
            <span className={s.dishMeta}><span><span className={s.veg} data-veg={d.veg === 'nonveg' ? 'non' : d.veg === 'egg' ? 'egg' : 'veg'} aria-hidden="true"/>{labels[d.veg] ?? d.veg}</span>
              <span><Icon name="flame" size={13}/>{spiceWord(d.spice)} {d.spice}/5</span>{d.eta !== null && <span><Icon name="clock" size={13}/>{d.eta} min</span>}</span>
            <small className={s.tags}>{d.allergens.length ? 'Allergen tags: ' + d.allergens.join(', ').replaceAll('_', ' ') : 'No allergen tags listed'}</small>
            {d.hint && !d.blocked && <small className={g.blocked}>{d.hint}</small>}
            {d.blocked ? <small className={g.blocked}>{d.blocked}</small>
              : view.open && <button type="button" disabled={busy} aria-label={'Add ' + d.name + ' to the group order'} onClick={() => add(d.id, d.name)}><Icon name="plus" size={15}/>Add</button>}
          </li>)}</ol>
        </section>
        <aside className={s.cart} aria-label="Group cart">
          <div className={s.cartHead}><h2><Icon name="cart" size={18}/> Group cart</h2></div>
          {!view.cart.items.length && <div className={s.empty}><Icon name="cart" size={22}/><p>Nothing added yet.</p></div>}
          {view.cart.items.map(i => <div className={s.line} key={i.dish_id}>
            <span className={s.item}>{i.quantity} × {i.name}<small>{i.by.length ? 'Added by ' + i.by.join(', ') + (i.quantity > i.by.length ? ' and the host' : '') : 'Added by the host'}</small></span>
            {i.mine > 0 && view.open && <button type="button" className={s.iconButton} disabled={busy} aria-label={'Remove one ' + i.name + ' you added'} title="Remove one you added"
              onClick={() => void act({action:'remove', dish_id:i.dish_id}, 'Removed one ' + i.name + '.')}><Icon name="minus" size={15}/></button>}
            <strong className="num">{money(i.line_total)}</strong></div>)}
          {view.cart.items.length > 0 && <div className={s.total}><span>Total</span><b className="num">{money(view.cart.total)}</b></div>}
          <p className={s.note}>The host’s delivery address, budget and allergy rules apply to the whole order. Prices and availability are checked again when the host reviews it.</p>
        </aside>
      </>}
    </div>
  </main>
}
