'use client'

// R59: Review order, a page state of /genie (?view=review). Cart → Review order → Place order without typing; asking
// Genie to review ("checkout") opens the same view. It shows only the server's reviewed preview (items, total, ETA,
// address, reasons) and the cart's saved restrictions; "Place order" sends the same "yes" the chat card sends, so the
// server's confirmation, unchanged-cart, allergy, deadline and ₹2,000 / budget second-yes checks all still apply.
import Link from 'next/link'
import type {ReactNode} from 'react'
import type {Cart} from '../../../src/agent/contract.ts'
import {checkLines, friendly} from './view.ts'
import type {ReviewState} from './review.ts'
import {OrderTracker} from '../OrderTracker.tsx'
import {Icon} from '../../icons.tsx'
import s from './genie.module.css'
import r from './review.module.css'

const money = (n:number) => '₹' + n.toLocaleString('en-IN')
const diets:Record<string, string> = {veg:'Vegetarian', nonveg:'Non-vegetarian', jain:'Jain', eggetarian:'Eggetarian'}
const reasonText:Record<string, string> = {ABOVE_2000:'above ₹2,000', OVER_BUDGET:'above your default budget'}

type Props = {
  state:ReviewState, cart:Cart|null, group:boolean, canAct:boolean,
  /** Who added each line, for a group order (the host's view of the shared cart). */
  addedBy?:(dishId:string) => ReactNode
  closing?:ReactNode
  onPlace:(again:boolean) => void, onReviewAgain:() => void, onBack:() => void, onCancel:() => void
}

export function ReviewOrder({state, cart, group, canAct, addedBy, closing, onPlace, onReviewAgain, onBack, onCancel}:Props) {
  const summary = 'summary' in state ? state.summary : null
  const checks = 'checks' in state ? state.checks : null
  const saved = cart?.restrictions.saved
  const title = state.kind === 'placed' ? 'Order placed' : state.kind === 'ready' && state.again ? 'Confirm again' : 'Review order'
  return <section className={r.review} aria-labelledby="review-title" data-state={state.kind}>
    <div className={r.top}>
      <button type="button" className={r.back} onClick={onBack}><Icon name="arrowLeft" size={16}/>Back to chat</button>
      {group && state.kind !== 'placed' && <span className={r.host}><Icon name="users" size={14}/> Group order · host review</span>}
    </div>
    <h1 id="review-title" tabIndex={-1}>{title}</h1>

    {state.kind === 'preparing' && <p className={r.status} role="status" aria-busy="true"><Icon name="loader" size={16} className={s.spin}/> Checking your cart, prices and delivery…</p>}

    {state.kind === 'problem' && <div className={r.problem} role="alert">
      <p>{state.text ? friendly(state.text) : 'There’s no review to show right now.'}</p>
      <div className={r.actions}>
        <button type="button" className={s.primary} disabled={!canAct || !cart?.items.length} onClick={onReviewAgain}><Icon name="receipt" size={16}/>Review cart again</button>
        <button type="button" className={s.secondary} onClick={onBack}>Back to chat</button>
      </div></div>}

    {state.kind === 'changed' && <div className={r.changed} role="alert">
      <Icon name="alert" size={18}/>
      <div><strong>{state.budget ? 'Your budget was updated' : 'Your cart was updated'}</strong>
        <p>{state.budget ? 'Your budget changed after this review, so it can’t be placed. Review again with the new budget before placing the order.' : (group ? 'Someone in the group changed the cart' : 'The cart changed') + ' after this review, so it can’t be placed. Review the latest cart before placing the order.'}</p></div>
      <button type="button" className={s.primary} disabled={!canAct} onClick={onReviewAgain}><Icon name="refresh" size={16}/>Review latest</button>
    </div>}

    {state.kind === 'placed' && <div className={r.placed}>
      <p className={r.done} role="status"><Icon name="circleCheck" size={20}/> Your order is placed{summary?.restaurant ? ' with ' + summary.restaurant : ''}. It’s simulated: nothing is cooked, delivered or charged.</p>
      {summary && <dl className={r.facts}>
        <dt>Total</dt><dd className="num">{money(summary.total)}</dd>
        <dt>Estimated delivery time (ETA)</dt><dd>about {summary.eta} min</dd>
        <dt>Delivery to</dt><dd>{summary.address}</dd>
      </dl>}
      <OrderTracker id={state.orderId}/>
      <div className={r.actions}>
        <Link href={'/orders?order=' + encodeURIComponent(state.orderId)} className={s.cta}><Icon name="package" size={16}/>Track order</Link>
        <button type="button" className={s.secondary} onClick={onBack}>Back to Genie</button>
      </div>
    </div>}

    {summary && state.kind !== 'placed' && <div className={r.grid} aria-disabled={state.kind === 'changed' || undefined}>
      <div className={r.col}>
        <section className={r.card} aria-labelledby="review-details">
          <h2 id="review-details">Order details</h2>
          <dl className={r.facts}>
            {summary.restaurant && <><dt><Icon name="utensils" size={15}/> Restaurant</dt><dd>{summary.restaurant}</dd><dd/></>}
            <dt><Icon name="mapPin" size={15}/> Delivery to</dt><dd>{summary.address}</dd>
            <dd><Link href="/account#delivery" className={r.edit} aria-label="Edit delivery details">Edit</Link></dd>
            {saved && <><dt><Icon name="leaf" size={15}/> Food preferences</dt>
              <dd>{diets[saved.diet] ?? saved.diet}{saved.allergens.length ? ' · avoids ' + saved.allergens.map(a => a.replaceAll('_', ' ')).join(', ') : ' · no saved allergens'}</dd>
              <dd><Link href="/account#food" className={r.edit} aria-label="Edit food preferences">Edit</Link></dd></>}
            {cart && <><dt><Icon name="wallet" size={15}/> Budget</dt><dd className="num">{money(cart.budget)}</dd>
              <dd><Link href="/account#budget" className={r.edit} aria-label="Edit budget">Edit</Link></dd></>}
            <dt><Icon name="clock" size={15}/> Estimated delivery time (ETA)</dt><dd>about {summary.eta} min</dd><dd/>
          </dl>
          {closing}
        </section>
        <section className={r.card} aria-labelledby="review-items">
          <h2 id="review-items">Items</h2>
          <ul className={r.lines}>{summary.items.map(i => <li key={i.dish_id}>
            <span>{i.quantity} × {i.name}<small className="num">{money(i.unit_price)} each</small>{addedBy?.(i.dish_id)}</span>
            <b className="num">{money(i.line_total)}</b></li>)}</ul>
          <div className={s.totalRow}><strong>Total</strong><strong className="num">{money(summary.total)}</strong></div>
          <p className={r.small}>Orders are simulated: no delivery fee, tax or payment is added.</p>
        </section>
      </div>
      <aside className={r.card + ' ' + r.side} aria-labelledby="review-place">
        <h2 id="review-place">Place order</h2>
        <div className={r.sum}><span>Total</span><b className="num">{money(summary.total)}</b></div>
        {summary.reasons.length > 0 && <p className={s.warning}>This order is {summary.reasons.map(x => reasonText[x]).join(' and ')}, so it needs a second yes.</p>}
        <ul className={s.checks} aria-label="Checks for this review">{checkLines(checks).map((line, j) => <li key={j}>{line}</li>)}</ul>
        {state.kind === 'ready' || state.kind === 'placing' ? <>
          <button type="button" className={s.primary + ' ' + r.place} disabled={!canAct || state.kind === 'placing'} aria-busy={state.kind === 'placing' || undefined}
            onClick={() => onPlace(state.kind === 'ready' && state.again)}>
            {state.kind === 'placing' ? <><Icon name="loader" size={16} className={s.spin}/>Placing order…</>
              : <><Icon name="clipboardCheck" size={16}/>{state.again ? 'Confirm again' : group ? 'Place order (host)' : 'Place order'} · {money(summary.total)}</>}</button>
          {state.kind === 'ready' && <button type="button" className={s.secondary + ' ' + r.place} disabled={!canAct} onClick={onCancel}>Cancel review</button>}
        </> : <p className={r.small}>Review the latest cart to place this order.</p>}
        <small className={r.small}>Valid until {new Date(summary.expires).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}. Nothing is placed until you press Place order.</small>
        {/* R59: diets are per person in a group; the host's address, budget and allergy rules cover the whole order. */}
        {group && <p className={r.small}>Only you, the host, can place this order. Each person’s dishes were checked against their own saved diet and allergies. Your delivery address, budget and allergy rules apply to the whole order.</p>}
      </aside>
    </div>}
  </section>
}
