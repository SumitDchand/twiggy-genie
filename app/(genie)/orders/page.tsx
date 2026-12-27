'use client'

// R59: Orders. The signed-in person's own placed orders (simulated), active first, with All / Personal / Group filters,
// each order's details and its status steps; an active order streams live status from /api/track. This page never
// places, changes or cancels an order (cancelling stays in Genie's chat, which asks first).
// R65 (D-43): the layout follows the owner's reference (icon tiles, filter pills with counts, a five-step timeline,
// a facts box, items and the simulated-order note), and Reorder sends a past order's dishes back to Genie's cart.
// Genie's suggestion memory (the last five orders it uses for "my usual") is separate and is not this list.
import Link from 'next/link'
import {useEffect, useEffectEvent, useState} from 'react'
import s from '../genie/genie.module.css'
import o from './orders.module.css'
import {ThemeToggle} from '../../ThemeToggle.tsx'
import {MainNav} from '../MainNav.tsx'
import {ProfileBadge} from '../group/People.tsx'
import {Icon, type IconName} from '../../icons.tsx'
import {stepLabel, Timeline, useTrack} from '../OrderTracker.tsx'
import {addedLine, filterCounts, filterOrders, headLine, ORDER_FILTERS, ORDERS_POLL_MS, pickOrder, portions, reorderLines, shortWhen, type OrderFilter} from './list.ts'
import type {OrderEntry} from '../../../src/domain/orders.ts'

const money = (n:number) => '₹' + n.toLocaleString('en-IN')
const time = (iso:string) => new Date(iso).toLocaleTimeString('en-IN', {hour:'2-digit', minute:'2-digit', hour12:false})
const filterIcon:Record<OrderFilter, IconName|null> = {all:null, personal:'user', group:'users'}
const statusIcon = (status:string):IconName => status === 'DELIVERED' ? 'circleCheck' : status === 'CANCELLED' ? 'circleX' : status === 'OUT_FOR_DELIVERY' ? 'truck' : 'clock'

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
  const counts = filterCounts(orders)
  // The heading sits at the top of the list column, level with the details (as in the reference).
  const heading = <div className={o.head}>
    <span className={o.tile + ' ' + o.tileLg} aria-hidden="true"><Icon name="bag" size={30}/></span>
    <div>
      <h1>Orders</h1>
      <p className={o.muted} aria-live="polite">{state.kind === 'ready' ? headLine(all.active.length, all.past.length)
        : state.kind === 'loading' ? 'Loading your orders…' : ''}</p>
    </div>
  </div>
  return <main className={s.page}>
    <header><Link href="/" className={s.brand}><span className={s.mark} aria-hidden="true"><Icon name="sparkles" size={16}/></span> <b className={s.name}>Twiggy Genie</b></Link>
      <div className={s.end}><MainNav/><ProfileBadge/><ThemeToggle/></div></header>
    <div className={o.wrap}>
      {state.kind !== 'ready' && heading}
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
      : <div className={o.layout}>
        <div className={o.lists}>
          {heading}
          <div className={o.filters} role="group" aria-label="Show orders">
            {ORDER_FILTERS.map(f => { const icon = filterIcon[f.key]
              return <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {icon && <Icon name={icon} size={18}/>}{f.label} ({counts[f.key]})</button> })}
          </div>
          {!shown.length && <section className={o.panel + ' ' + o.empty}><span className={o.tile} aria-hidden="true"><Icon name="bag" size={24}/></span>
            <p>{orders.length ? 'No ' + (filter === 'group' ? 'group' : 'personal') + ' orders yet.' : 'No orders yet. Ask Genie for something to eat, review the order and place it; it will appear here.'}</p>
            {!orders.length && <Link href="/genie" className={s.cta}>Open Genie</Link>}</section>}
          <OrderList title="Active Orders" orders={active} open={open?.order_id ?? null} onChoose={choose}/>
          <OrderList title="Past Orders" orders={past} open={open?.order_id ?? null} onChoose={choose}/>
        </div>
        {open && <Details key={open.order_id} order={open}/>}
      </div>}
    </div>
  </main>
}

/** "Added by You" when one person added the whole line (as in the reference); "You 1 · Asha 1" when it was shared. */
function addedText(order:OrderEntry, dish:string, quantity:number) {
  const rows = order.group?.added[dish] ?? []
  if (rows.length === 1 && rows[0].quantity === quantity) {
    const p = order.group!.people.find(q => q.key === rows[0].key)
    return p?.you ? 'You' : p?.name ?? 'Someone'
  }
  return addedLine(order, dish)
}

function StatusPill({status}:{status:string}) {
  return <span className={o.pill} data-status={status}><Icon name={statusIcon(status)} size={15}/>{stepLabel[status] ?? status}</span>
}

function OrderList({title, orders, open, onChoose}:{title:string, orders:OrderEntry[], open:string|null, onChoose:(id:string) => void}) {
  if (!orders.length) return null
  const id = 'orders-' + title.split(' ')[0].toLowerCase()
  return <section aria-labelledby={id} className={o.group}>
    <h2 id={id}>{title}</h2>
    <ul className={o.list}>{orders.map(order => { const group = order.type === 'group'
      return <li key={order.order_id}>
        <button type="button" className={o.row} aria-current={order.order_id === open || undefined} aria-controls="order-details" onClick={() => onChoose(order.order_id)}>
          <span className={o.tile} aria-hidden="true"><Icon name={group ? 'users' : 'bag'} size={26}/></span>
          <span className={o.rowBody}>
            <strong>{order.restaurant_name}</strong>
            <span><Icon name={group ? 'users' : 'user'} size={16}/>{group ? 'Group order' : 'Personal order'}</span>
            <span><Icon name="clock" size={16}/>{shortWhen(order.placed_at)}</span>
          </span>
          <span className={o.rowEnd}><b className="num">{money(order.total)}</b><StatusPill status={order.status}/></span>
          <span className={o.chev} aria-hidden="true"><Icon name="chevronRight" size={20}/></span>
        </button></li> })}</ul>
  </section>
}

/** An active order's timeline follows the live status stream; a finished one is drawn from its stored timeline. */
function LiveTimeline({order}:{order:OrderEntry}) {
  const {frame, note} = useTrack(order.order_id)
  return <>
    <Timeline className={o.timeline} status={frame?.status ?? order.status} timeline={frame?.timeline ?? order.timeline}/>
    <p className={o.live} aria-live="polite">{note}</p>
  </>
}

function Details({order}:{order:OrderEntry}) {
  const ended = order.status === 'DELIVERED' ? 'Delivered on' : order.status === 'CANCELLED' ? 'Cancelled on' : null
  const endedAt = order.status === 'CANCELLED' ? order.cancelled_at : order.timeline.find(t => t.status === 'DELIVERED')?.at ?? null
  const group = order.type === 'group'
  const again = reorderLines(order)
  const count = portions(order)
  return <section id="order-details" className={o.panel + ' ' + o.details} aria-labelledby="order-title" tabIndex={-1}>
    <p className={o.kind}><Icon name={group ? 'users' : 'user'} size={18}/>{group ? 'Group order • You were the host' : 'Personal order'}</p>
    <div className={o.detailHead}>
      <span className={o.tile + ' ' + o.tileLg} aria-hidden="true"><Icon name="store" size={30}/></span>
      <div><h2 id="order-title">{order.restaurant_name}</h2><StatusPill status={order.status}/></div>
      <b className={o.bigPrice + ' num'}>{money(order.total)}</b>
    </div>
    {order.active ? <LiveTimeline order={order}/>
      : order.status === 'CANCELLED' ? <p className={o.cancelled}>This order was cancelled{endedAt ? ' on ' + shortWhen(endedAt) : ''}.</p>
      : <Timeline className={o.timeline} status={order.status} timeline={order.timeline}/>}
    <dl className={o.facts}>
      <div><dt><Icon name="mapPin" size={20}/>Delivery to</dt><dd>{order.delivery_address.label}</dd></div>
      <div><dt><Icon name="calendar" size={20}/>Placed on</dt><dd>{shortWhen(order.placed_at)}</dd></div>
      <div><dt><Icon name={ended ? statusIcon(order.status) : 'clock'} size={20}/>{ended ?? 'Estimated delivery'}</dt>
        <dd>{ended ? shortWhen(endedAt) || '—' : time(order.estimated_delivery_at) + ' (about ' + order.eta_minutes + ' min after placing)'}</dd></div>
    </dl>
    <h3 className={o.itemsTitle}>Items <span className={o.count}>{count}</span></h3>
    <ul className={o.items}>{order.items.map(i => <li key={i.dish_id}>
      <span className={o.tile + ' ' + o.tileSm} aria-hidden="true"><Icon name="utensils" size={22}/></span>
      <span className={o.itemName}>{i.quantity} × {i.name}{order.group && <small>Added by {addedText(order, i.dish_id, i.quantity)}</small>}</span>
      <b className="num">{money(i.line_total)}</b></li>)}</ul>
    <div className={o.totalRow}><span>Total</span><b className="num">{money(order.total)}</b></div>
    {!order.active && (again.length
      ? <div className={o.again}>
          <Link href={'/genie?reorder=' + encodeURIComponent(order.order_id)} className={s.cta + ' ' + o.reorder}><Icon name="repeat" size={18}/>{group ? 'Reorder my dishes' : 'Reorder'}</Link>
          <p className={o.small}>{group ? 'Adds the dishes you added to your cart in Genie. Friends add their own in a new group order. ' : 'Adds these dishes to your cart in Genie. '}
            Today’s prices and checks apply, and you review the order before anything is placed.</p>
        </div>
      : <p className={o.small}>Nothing to reorder: every dish in this group order was added by a friend.</p>)}
    {order.cancellable && <p className={o.small}>To cancel, tell <Link href="/genie">Genie</Link> “cancel order” and the order reference below; it asks you to confirm first.</p>}
    <p className={o.info}><Icon name="info" size={20}/><span>Simulated order: nothing is cooked, delivered or charged. ETA is modelled from preparation and travel time, not a live courier position.</span></p>
    {order.active && <details className={s.ref}><summary>Order reference</summary><code>{order.order_id}</code></details>}
  </section>
}
