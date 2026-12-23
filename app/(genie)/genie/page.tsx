'use client'

import Link from 'next/link'
import {useEffect,useEffectEvent,useRef,useState,type FormEvent} from 'react'
import type {Cart} from '../../../src/agent/contract.ts'
import {presentation,type Availability} from '../../../src/agent/availability.ts'
import {accountChanged,begin,checkLines,DEADLINE,empty,profileChanged,receive,request,SESSION_CHANNEL,sessionGuard,settle,WARNINGS,type Shown} from './view.ts'
import {allergyPause,chatNotices,hasChatRestrictions,type Caps} from '../allergyNotice.ts'
import {noticeKind,type Notice} from '../session.ts'
import s from './genie.module.css'

const money=(n:number)=>'₹'+n.toLocaleString('en-IN')
const reasons:Record<string,string>={ABOVE_2000:'above ₹2,000',OVER_BUDGET:'above your default budget'}
const status={calling:'Running',ok:'Complete',refused:'Declined',unknown:'Unverified'}
const labels={veg:'Vegetarian',nonveg:'Non-vegetarian',egg:'Contains egg',eggetarian:'Eggetarian',jain:'Jain'}
const tags=(values:string[])=>values.map(v=>v.replaceAll('_',' ')).join(', ')

function Restrictions({cart,caps}:{cart:Cart,caps:Caps}) {
  const {saved,chat,blockedItems}=cart.restrictions
  const allergy=allergyPause(cart,caps)
  const notices=chatNotices(cart,caps)
  const paused=!!allergy||saved.unknown||chat.unverified||blockedItems.length>0||
    (chat.cap!==null && cart.total>chat.cap)
  return <section className={s.limits} aria-label="Order restrictions">
    <strong>Delivery profile</strong>
    <div>{labels[saved.diet]}{saved.allergens.length>0 && ' · Avoid '+tags(saved.allergens)}</div>
    {saved.unknown && <p className={s.warning}>A saved restriction cannot be checked. <Link href="/account">Review profile</Link></p>}
    {hasChatRestrictions(cart) && <>
      <strong>In this chat</strong>
      {chat.diets.length>0 && <div>{chat.diets.map(d=>labels[d]).join(' · ')}</div>}
      {chat.allergens.length>0 && <div>Avoid {tags(chat.allergens)}</div>}
      {chat.etaMinutes!==undefined && <div>Search for delivery within {chat.etaMinutes} min · estimated</div>}
      {chat.cap!==null && <div className={cart.total>chat.cap?s.warning:undefined}>
        {chat.cap<0?'No order fits this limit.':'Spending limit · '+money(chat.cap)}
        {chat.cap>=0 && cart.total>chat.cap && ' · Reduce by '+money(cart.total-chat.cap)}
      </div>}
      {notices.clarify && <p className={s.warning}>For “{notices.clarify}”, reply “food only” to search or “avoid” followed by the ingredient. Your existing restrictions stay active.</p>}
      {notices.lines.map(line=><p key={line} className={s.warning}>{line}</p>)}
    </>}
    {allergy && <div role="note" aria-label="Allergy ordering pause" className={s.warning}>{allergy.map(line=><p key={line}>{line}</p>)}</div>}
    {blockedItems.length>0 && <p className={s.warning}>Blocked items · {blockedItems.join(', ')}</p>}
    {cart.blocked && !paused && <p className={s.warning}>Checkout paused. Review your cart and restrictions.</p>}
  </section>
}

export default function Genie() {
  const [shown,setShown]=useState<Shown>(empty)
  const {rows,cart}=shown
  const [availability,setAvailability]=useState<Availability>({kind:'checking',ready:null})
  const {ready}=availability
  const view=presentation(availability)
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const log=useRef<HTMLDivElement>(null)
  useEffect(()=>{const el=log.current;if (el) el.scrollTop=el.scrollHeight},[shown,availability])
  // One request at a time per session epoch (CX-29). An account change or unmount aborts the request in flight,
  // and its late result or events are never displayed.
  const [guard]=useState(sessionGuard)
  async function send(text:string) {
    if (text && !ready?.model) return
    const turn=guard.begin()
    if (!turn) return
    setBusy(true)
    setShown(old=>begin(old,text))
    setMessage('')
    if (!text) setAvailability({kind:'checking',ready:null})
    // Bounded: a stream that never ends settles as interrupted. A failed message keeps only this turn's
    // streamed outcome and warns; account failures clear everything. Nothing is retried.
    const result=await request({fetch:(input,init)=>fetch(input,init),message:text,cursor:ready?.cursor??'',
      signal:turn.signal,deadlineMs:text?DEADLINE.message:DEADLINE.sync,current:turn.current,
      receive:event=>setShown(old=>receive(old,event))})
    turn.end()
    if (!result) return
    setShown(old=>settle(old,text,result))
    setAvailability(result)
    setBusy(false)
  }
  const sync=useEffectEvent(()=>void send(''))
  // An account change or a saved profile (same account) both invalidate anything shown or in flight (R21, R25).
  const accountChange=useEffectEvent((kind:Notice)=>{
    guard.change()
    setBusy(false)
    setShown(kind==='profile'?profileChanged():accountChanged())
    setAvailability({kind:'checking',ready:null})
    void send('')
  })
  useEffect(()=>{
    if (typeof BroadcastChannel==='undefined') return
    const channel=new BroadcastChannel(SESSION_CHANNEL)
    channel.onmessage=e=>accountChange(noticeKind(e.data))
    return ()=>channel.close()
  },[])
  // Start with a read-only sync. Actions and messages require a ready session.
  useEffect(()=>{
    const start=setTimeout(()=>sync(),0)
    return ()=>{clearTimeout(start);guard.change()}
  },[guard])
  function submit(e:FormEvent) {e.preventDefault();if (message.trim()) void send(message.trim())}
  return <main className={s.page}>
    <header><Link href="/" className={s.brand}><span aria-hidden="true">✳</span> Twiggy Genie</Link>
      <Link href="/account">Delivery profile ↗</Link></header>
    <div className={s.workspace}>
      <section className={s.chat} aria-label="Chat with Genie">
        <div ref={log} role="log" aria-live="polite" className={s.log}>
          {!rows.some(r=>r.type==='user') && <div className={s.intro}>
            <p className={s.label}>{ready?.model?'Your ordering assistant':'Genie status'}</p>
            <h1>{view.title}</h1>
            <p>{view.detail}</p>
            {availability.kind==='signedOut'&&<Link href="/account">Log in or sign up</Link>}
          </div>}
          {rows.map((r,i)=>{
            if (r.type==='trace') return <div className={s.trace} key={i}><code>{r.tool}</code><span>{status[r.status]}</span></div>
            if (r.type==='choices') return <ol className={s.choices} key={i}>{r.choices.map(c=>
              <li key={c.id}><strong>{c.name}</strong> · {money(c.price)}<br/>
                <small>{c.id} · {c.restaurant} · Spice {c.spice}/5{c.eta!==null && ' · About '+c.eta+' min'}</small><br/>
                <small>{labels[c.veg]} · {c.allergens.length?'Tagged '+tags(c.allergens):'No allergen tags listed'}</small>
              </li>)}</ol>
            if (r.type==='preview') return <article className={s.summary} key={i}>
              <h2>{r.again?'Confirm again':'Review your order'}</h2>
              {r.summary.items.map(item=><div className={s.line} key={item.dish_id}><span>{item.quantity} × {item.name}</span><b>{money(item.line_total)}</b></div>)}
              <div className={s.line}><strong>Total</strong><strong>{money(r.summary.total)}</strong></div>
              <p>{r.summary.address} · About {r.summary.eta} min</p>
              {r.summary.reasons.length>0 && <p className={s.warning}>This is {r.summary.reasons.map(reason=>reasons[reason]).join(' and ')}.</p>}
              <ul aria-label="Checks for this review">{checkLines(r.checks).map((line,j)=><li key={j}><small>{line}</small></li>)}</ul>
              <small>Valid until {new Date(r.summary.expires).toLocaleTimeString()}</small>
            </article>
            return <p key={i} className={r.type==='user'?s.user:s.reply}>{r.text}</p>
          })}
          {shown.warning && <p role="alert" className={s.warning}>{WARNINGS[shown.warning]}</p>}
        </div>
        <div className={s.composer}>
          <div role="status" className={s.notice}>{view.notice}</div>
          <form onSubmit={submit}>
            <input aria-label="Message Genie" disabled={busy||!ready?.model} value={message} maxLength={1000}
              placeholder={busy?'Checking with Twiggy…':ready?.model?'Ask Genie about a dish':'Chat unavailable'} onChange={e=>setMessage(e.target.value)}/>
            <button disabled={!message.trim()||busy||!ready?.model}>Send ↑</button>
          </form>
        </div>
      </section>
      <aside className={s.cart} aria-label="Server cart">
        <div className={s.line}><h2>Your cart</h2>
          {availability.kind!=='signedOut'&&availability.kind!=='origin'&&
            <button type="button" disabled={busy} onClick={()=>void send('')}>Refresh</button>}</div>
        {!cart?<p>{view.cart||'Checking your cart…'}</p>:<>
          {!cart.items.length && <p>Your cart is empty.</p>}
          {cart.items.map(item=><div className={s.line} key={item.dish_id}>
            <span>{item.quantity} × {item.name}<small>{item.dish_id} · {money(item.unit_price)} each</small></span>
            <strong>{money(item.line_total)}</strong></div>)}
          <div className={s.total}><span>Total</span><b>{money(cart.total)}</b></div>
          <p>Default budget · {money(cart.budget)}</p>
          {cart.total>cart.budget && <p className={s.warning}>{money(cart.total-cart.budget)} over budget</p>}
          <small>From view_cart · Revision {cart.version}</small>
          <Restrictions cart={cart} caps={{chat:!!ready?.model,checkout:!!ready?.model&&!!ready.checkout}}/>
        </>}
        {ready?.model&&ready.checkout&&<section className={s.limits} aria-label="Order suggestions">
          <strong>Order history for suggestions · {ready.useHistory?'On':'Off'}</strong>
          <p>When on, Genie remembers up to five new orders in this chat. Turning it off clears this list and keeps your orders and restrictions.</p>
          <button type="button" disabled={busy} onClick={()=>void send(ready.useHistory?'stop using order history':'use order history')}>
            {ready.useHistory?'Turn off and clear list':'Use order history'}</button>
        </section>}
        {ready?.model&&<button type="button" disabled={busy} onClick={()=>void send('reset tastes')}>Reset likes, dislikes and spice preferences</button>}
        {cart&&<p className={s.note}>{ready?.model&&'Depending on server configuration, chat messages may be sent to an external AI model provider; don’t include personal or health details. Refreshing clears approvals. Chat understands limited English. '}Save restrictions in your profile. Menu tags cannot verify kitchen cross-contact.</p>}
      </aside>
    </div>
  </main>
}
