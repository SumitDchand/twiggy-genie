'use client'

// R59: Orders. The signed-in person's own placed orders (simulated), active first, with All / Personal / Group filters,
// each order's details and its status steps; an active order streams live status from /api/track. Read-only: this
// page never places, changes or cancels an order (cancelling stays in Genie's chat, which asks first).
// Genie's suggestion memory (the last five orders it uses for "my usual") is separate and is not this list.
import Link from 'next/link'
import {useEffect, useEffectEvent, useState} from 'react'
import s from '../genie/genie.module.css'
import o from './orders.module.css'
import {ThemeToggle} from '../../ThemeToggle.tsx'
import {MainNav} from '../MainNav.tsx'
import {Avatar, ProfileBadge} from '../group/People.tsx'
import {Icon} from '../../icons.tsx'
import {OrderTracker, Steps, stepLabel} from '../OrderTracker.tsx'
import {addedLine, filterOrders, itemsLine, ORDER_FILTERS, ORDERS_POLL_MS, pickOrder, portions, summaryLine, type OrderFilter} from './list.ts'
import type {OrderEntry} from '../../../src/domain/orders.ts'

const money = (n:number) => '₹' + n.toLocaleString('en-IN')
const when = (iso:string|null) => iso && Number.isFinite(Date.parse(iso))
  ? new Date(iso).toLocaleString([], {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'}) : ''
const time = (iso:string) => new Date(iso).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})

type State = {kind:'loading'} | {kind:'signedOut'} | {kind:'off'} | {kind:'problem'} | {kind:'ready', orders:OrderEntry[]}

export default function Orders() {
  const [state, setState] = useState<State>({kind:'loading'})
  const [filter, setFilter] = useState<OrderFilter>('all')
  // ?order=<id> (from the review page's "Track order") opens that order. Read from window.location, not useSearchParams,
  // so the page needs no Suspense boundary; the first render shows only the loading state, so hydration matches.
  const [chosen, setChosen] = useState<string|null>(() => typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('order'))

  async function load() {
    try {
      const r = await fetch('/api/orders', {cache:'no-store', credentials:'same-origin'})
      if (r.status === 401) { setState({kind:'signedOut'}); return }
      if (!r.ok) { setState(old => old.kind === 'ready' ? old : {kind:'problem'}); return }
      const data = await r.json() as {checkout:boolean, orders:OrderEntry[]}
      setState(data.checkout ? {kind:'ready', orders:data.orders} : {kind:'off'})
    } catch { setState(old => old.kind === 'ready' ? old : {kind:'problem'}) }
  }
  const poll = useEffectEvent(() => load())
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') void poll() }
    tick()
    const id = setInterval(tick, ORDERS_POLL_MS)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick) }
  }, [])

  function choose(id:string) {
    setChosen(id)
    const url = new URL(window.location.href); url.searchParams.set('order', id)
    window.history.replaceState(null, '', url)
    // On a phone the details sit below the list: bring them into view.
    if (window.matchMedia('(max-width: 52rem)').matches) document.getElementById('order-details')?.scrollIntoView({block:'start'})
  }

  const orders = state.kind === 'ready' ? state.orders : []
  const {active, past} = filterOrders(orders, filter)
  const shown = [...active, ...past]
  const open = pickOrder(shown, chosen)
  const all = filterOrders(orders, 'all')
  return <main className={s.page}>
    <header><Link href="/" className={s.brand}><span className={s.mark} aria-hidden="true"><Icon name="sparkles" size={16}/></span> <b className={s.name}>Twiggy Genie</b></Link>
      <div className={s.end}><MainNav/><ProfileBadge/><ThemeToggle/></div></header>
    <div className={o.wrap}>
      <div className={o.head}>
        <h1>Orders</h1>
        <p className={o.muted} aria-live="polite">{state.kind === 'ready' ? summaryLine(all.active.length, all.past.length) + ' · simulated, nothing is charged'
          : state.kind === 'loading' ? 'Loading your orders…' : ''}</p>
      </div>
      {state.kind === 'signedOut' ? <section className={o.panel}><h2>Log in to see your orders</h2>
          <p>Orders you place in Genie, on your own or as a group host, appear here with their status.</p>
          <Link href="/account" className={s.cta}>Log in or sign up</Link></section>
      : state.kind === 'off' ? <section className={o.panel}><h2>Ordering is switched off</h2>
          <p>This deployment doesn’t place orders, so there is nothing to list. You can still search menus and build a cart in Genie.</p>
          <Link href="/genie" className={s.cta}>Open Genie</Link></section>
      : state.kind === 'problem' ? <section className={o.panel}><h2>Couldn’t load your orders</h2>
          <p role="alert">Something went wrong reading your orders. Your orders aren’t affected.</p>
          <button type="button" className={s.primary + ' ' + o.inline} onClick={() => { setState({kind:'loading'}); void load() }}>Try again</button></section>
      : state.kind === 'loading' ? <section className={o.panel} aria-busy="true"><p className={o.muted}>Loading your orders…</p></section>
      : <>
        <div className={o.filters} role="group" aria-label="Show orders">
          {ORDER_FILTERS.map(f => <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</button>)}
        </div>
        <div className={o.layout}>
          <div className={o.lists}>
            {!shown.length && <section className={o.panel}><Icon name="clipboardList" size={22}/>
              <p>{orders.length ? 'No ' + (filter === 'group' ? 'group' : 'personal') + ' orders yet.' : 'No orders yet. Ask Genie for something to eat, review the order and say yes; it will appear here.'}</p>
              {!orders.length && <Link href="/genie" className={s.cta}>Open Genie</Link>}</section>}
            <OrderList title="Active" orders={active} open={open?.order_id ?? null} onChoose={choose}/>
            <OrderList title="Past" orders={past} open={open?.order_id ?? null} onChoose={choose}/>
            <p className={o.note}><Icon name="info" size={14}/> This is your order history. Genie’s suggestions (“my usual”) use its own short memory of your last five orders, kept separately.</p>
          </div>
          {open && <Details key={open.order_id} order={open}/>}
        </div>
      </>}
    </div>
  </main>
}

function OrderList({title, orders, open, onChoose}:{title:string, orders:OrderEntry[], open:string|null, onChoose:(id:string) => void}) {
  if (!orders.length) return null
  const id = 'orders-' + title.toLowerCase()
  return <section aria-labelledby={id} className={o.group}>
    <h2 id={id}>{title} <span className={o.count}>{orders.length}</span></h2>
    <ul className={o.list}>{orders.map(order => <li key={order.order_id}>
      <button type="button" className={o.row} aria-current={order.order_id === open || undefined} aria-controls="order-details" onClick={() => onChoose(order.order_id)}>
        <span className={o.rowTop}><strong>{order.restaurant_name}</strong><b className="num">{money(order.total)}</b></span>
        <span className={o.rowMeta}>
          <span className={s.badge} data-status={order.status}>{stepLabel[order.status] ?? order.status}</span>
          <span className={o.type} data-type={order.type}><Icon name={order.type === 'group' ? 'users' : 'user'} size={13}/>{order.type === 'group' ? 'Group' : 'Personal'}</span>
          <span>{when(order.placed_at)}</span>
        </span>
        <span className={o.rowItems}>{itemsLine(order)}</span>
        <span className={o.chev} aria-hidden="true"><Icon name="chevronRight" size={16}/></span>
      </button></li>)}</ul>
  </section>
}

function Details({order}:{order:OrderEntry}) {
  const ended = order.status === 'DELIVERED' ? 'Delivered' : order.status === 'CANCELLED' ? 'Cancelled' : null
  const endedAt = order.status === 'CANCELLED' ? order.cancelled_at : order.timeline.find(t => t.status === 'DELIVERED')?.at ?? null
  return <section id="order-details" className={o.panel + ' ' + o.details} aria-labelledby="order-title" tabIndex={-1}>
    <p className={s.label}><Icon name={order.type === 'group' ? 'users' : 'receipt'} size={13}/> {order.type === 'group' ? 'Group order · you were the host' : 'Personal order'}</p>
    <h2 id="order-title">{order.restaurant_name}</h2>
    {order.active ? <OrderTracker id={order.order_id} title="Live status"/>
      : <div className={o.steps}><span className={s.badge} data-status={order.status}>{stepLabel[order.status] ?? order.status}</span>
          {order.status === 'CANCELLED' ? <p>This order was cancelled{endedAt ? ' at ' + when(endedAt) : ''}.</p> : <Steps status={order.status} timeline={order.timeline} times/>}</div>}
    <dl className={o.facts}>
      <dt><Icon name="mapPin" size={15}/> Delivery to</dt><dd>{order.delivery_address.label}</dd>
      <dt><Icon name="clock" size={15}/> Placed</dt><dd>{when(order.placed_at)}</dd>
      <dt><Icon name="package" size={15}/> {ended ?? 'Estimated delivery'}</dt>
      <dd>{ended ? when(endedAt) || '—' : time(order.estimated_delivery_at) + ' (about ' + order.eta_minutes + ' min after placing)'}</dd>
    </dl>
    {order.group && <div className={o.people} aria-label="People in this group order">
      {order.group.people.map(p => <span key={p.key} className={o.person}><Avatar letter={p.letter} tone={p.tone} small/>{p.you ? 'You (host)' : p.name}</span>)}</div>}
    <h3 className={o.itemsTitle}>Items <span className={o.count}>{portions(order)}</span></h3>
    <ul className={o.items}>{order.items.map(i => <li key={i.dish_id}>
      <span>{i.quantity} × {i.name}{order.group && <small>Added by {addedLine(order, i.dish_id)}</small>}</span>
      <b className="num">{money(i.line_total)}</b></li>)}</ul>
    <div className={s.total}><span>Total</span><b className="num">{money(order.total)}</b></div>
    {order.cancellable && <p className={o.muted}>To cancel, tell <Link href="/genie">Genie</Link> “cancel order” and the order reference below; it asks you to confirm first.</p>}
    <p className={o.small}>Simulated order: nothing is cooked, delivered or charged. ETA is modelled from preparation and travel time, not a live courier position.</p>
    <details className={s.ref}><summary>Order reference</summary><code>{order.order_id}</code></details>
  </section>
}
