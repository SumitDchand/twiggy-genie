'use client'

import Link from 'next/link'
import {useEffect,useEffectEvent,useRef,useState,type FormEvent} from 'react'
import type {Cart} from '../../../src/agent/contract.ts'
import {presentation,type Availability} from '../../../src/agent/availability.ts'
import {accountChanged,begin,checkLines,DEADLINE,empty,profileChanged,receive,request,SESSION_CHANNEL,sessionGuard,settle,WARNINGS,closingText,type Shown} from './view.ts'
import {CHAT_NOTICE,panelStatus,tagNotice,type Caps} from '../allergyNotice.ts'
import {noticeKind,type Notice} from '../session.ts'
import type {TrackFrame} from '../../../src/agent/tracking.ts'
import s from './genie.module.css'
import {OTHER_STARTERS} from '../../../src/agent/starters.ts'
import {ThemeToggle} from '../../ThemeToggle.tsx'

const money=(n:number)=>'₹'+n.toLocaleString('en-IN')
const reasons:Record<string,string>={ABOVE_2000:'above ₹2,000',OVER_BUDGET:'above your default budget'}
const status={calling:'Running',ok:'Complete',refused:'Declined',unknown:'Unverified'}
const labels={veg:'Vegetarian',nonveg:'Non-vegetarian',egg:'Contains egg',eggetarian:'Eggetarian',jain:'Jain'}
const tags=(values:string[])=>values.map(v=>v.replaceAll('_',' ')).join(', ')

const STEPS=['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'] as const
const stepLabel:Record<string,string>={PLACED:'Placed',ACCEPTED:'Accepted',PREPARING:'Preparing',OUT_FOR_DELIVERY:'On the way',DELIVERED:'Delivered',CANCELLED:'Cancelled'}
const clock=(iso:string|null)=>iso&&Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):null

// R31 (G3): live status pushed by /api/track (Server-Sent Events). Display only; order actions still go through chat.
function OrderTracker({id}:{id:string}) {
  const [frame,setFrame]=useState<TrackFrame|null>(null)
  // Rendered only after a chat turn in the browser, so the capability check runs client-side.
  const [note,setNote]=useState(()=>typeof EventSource==='undefined'?'Live tracking is unavailable here. Ask Genie to track the order.':'Connecting to live tracking…')
  useEffect(()=>{
    if (typeof EventSource==='undefined') return
    const source=new EventSource('/api/track?order='+encodeURIComponent(id))
    source.addEventListener('status',e=>{
      try {
        const next=JSON.parse((e as MessageEvent<string>).data) as TrackFrame
        if (next.order_id===id && typeof next.status==='string' && Array.isArray(next.timeline)) {setFrame(next);setNote('Live')}
      } catch {/* ignore a malformed frame */}
    })
    source.addEventListener('end',()=>{setNote('Final status');source.close()})
    source.addEventListener('problem',e=>{
      let message='Live tracking stopped. Ask Genie to track the order.'
      try {const m=JSON.parse((e as MessageEvent<string>).data).message;if (typeof m==='string') message=m} catch {/* keep default */}
      setNote(message);source.close()
    })
    source.onerror=()=>setNote(n=>n==='Final status'?n:'Reconnecting…')
    return ()=>source.close()
  },[id])
  const status=frame?.status
  const reached=new Set(frame?.timeline.filter(t=>t.reached).map(t=>t.status))
  const eta=clock(frame?.estimated_delivery_at??null)
  return <article className={s.tracker} aria-label={'Live tracking for order '+id}>
    <div className={s.line}><h2>Order {id.length>14?id.slice(0,8)+'…':id}</h2>
      <span className={s.badge} data-status={status??'PENDING'}>{status?stepLabel[status]??status:'Waiting'}</span></div>
    {status==='CANCELLED'?<p>This order was cancelled.</p>:<ol className={s.steps}>
      {STEPS.map(step=><li key={step} data-reached={reached.has(step)||undefined} aria-current={status===step?'step':undefined}>{stepLabel[step]}</li>)}
    </ol>}
    <small aria-live="polite">{note}{eta&&status!=='DELIVERED'&&status!=='CANCELLED'?' · Estimated arrival '+eta:''} · Simulated order</small>
  </article>
}

// R33: the cart panel shows at most one status card (the most important), then a compact list of what is applied.
// Full explanations are folded into native <details>, which are keyboard and screen-reader accessible.
function Status({cart,caps}:{cart:Cart,caps:Caps}) {
  const status=panelStatus(cart,caps)
  if (!status) return null
  return <div role={status.tone==='info'?'status':'note'} aria-label={status.label} className={s.callout} data-tone={status.tone}>
    <strong>{status.title}</strong>
    <p>{status.summary}</p>
    {status.profileLink && <Link href="/account">Open delivery profile</Link>}
    {status.details.length>0 && <details><summary>Why, and what you can still do</summary>
      {status.details.map(line=><p key={line}>{line}</p>)}</details>}
  </div>
}

function Restrictions({cart}:{cart:Cart}) {
  const {saved,chat}=cart.restrictions
  const chatLimits=[...chat.diets.map(d=>labels[d]),...(chat.allergens.length?['avoid '+tags(chat.allergens)]:[]),
    ...(chat.etaMinutes!==undefined?['within '+chat.etaMinutes+' min (estimated)']:[])]
  const tagged=tagNotice(cart)
  return <section className={s.facts} aria-label="Order restrictions">
    <div className={s.line}><h3>Applied to suggestions</h3><Link href="/account" className={s.small}>Edit profile</Link></div>
    <dl>
      <dt>Diet</dt><dd>{labels[saved.diet]} <small>· profile</small></dd>
      <dt>Allergens</dt><dd>{saved.allergens.length?tags(saved.allergens):'None saved'}{saved.allergens.length>0&&<small> · profile</small>}
        {tagged&&<small className={s.block}>Tag-based ordering on: {tagged}</small>}</dd>
      {chatLimits.length>0&&<><dt>This chat</dt><dd>{chatLimits.join(' · ')}<small className={s.block}>Only for this chat, not saved.</small></dd></>}
    </dl>
  </section>
}

// R37: the closing-soon note counts down while the review card is open. It counts from when the card appeared
// (elapsed time, not the device clock, so a wrong phone clock cannot skew it). Owner: one plain line, no alarm styling.
// aria-live="off": the chat log is a live region, and a per-minute change must not be read out each time.
function ClosingNote({closing}:{closing:{restaurant:string,at:string,minutes:number}}) {
  const [shownAt]=useState(()=>Date.now())
  const [now,setNow]=useState(shownAt)
  useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),15_000);return ()=>clearInterval(id)},[])
  const left=closing.minutes-Math.floor((now-shownAt)/60_000)
  return <p className={s.closing} role="note" aria-live="off">
    <span aria-hidden="true">◷</span> {closingText(closing,left)}</p>
}

export default function Genie() {
  const [shown,setShown]=useState<Shown>(empty)
  const {rows,cart}=shown
  const [availability,setAvailability]=useState<Availability>({kind:'checking',ready:null})
  const {ready}=availability
  const view=presentation(availability)
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [starters,setStarters]=useState<string[]|null>(null)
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
    if (result.kind==='ready'&&result.ready.starters?.length) setStarters(result.ready.starters)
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
  // R31: a fresh conversation. The server cancels any pending preview and chat-only limits; the cart and profile stay.
  function newChat() {
    if (!window.confirm('Start a new chat? Any order preview waiting for “yes” is cancelled, and restrictions you mentioned only in this chat stop applying. Your cart and saved profile stay.')) return
    setShown(old=>({...old,rows:[],warning:null,from:0}))
    void send('start new chat')
  }
  const lastPreview=rows.findLastIndex(r=>r.type==='preview')
  const previewOpen=lastPreview>=0 && !rows.slice(lastPreview+1).some(r=>r.type==='user')
  const canChat=!busy && !!ready?.model
  // Mark single lines only when specific items are blocked; a chat-wide or allergy pause is explained by its own card.
  const itemsBlocked=!!cart&&panelStatus(cart,{chat:!!ready?.model,checkout:!!ready?.model&&!!ready.checkout})?.label==='Blocked items'
  // R39: the server picks the first chip from what this user's city actually serves (biryani only where it exists).
  // Until it answers, or if it doesn't, the chips skip the food suggestion rather than offer one that may not exist.
  const suggestions=starters??[...OTHER_STARTERS]
  return <main className={s.page}>
    <header><Link href="/" className={s.brand}><span aria-hidden="true">✳</span> <b className={s.name}>Twiggy Genie</b></Link>
      <div className={s.end}><nav aria-label="Main"><Link href="/genie" aria-current="page">Genie</Link><Link href="/account">Delivery profile</Link></nav>
        <ThemeToggle/></div></header>
    <div className={s.workspace}>
      <section className={s.chat} aria-label="Chat with Genie">
        <div ref={log} role="log" aria-live="polite" className={s.log}>
          {!rows.some(r=>r.type==='user') && <div className={s.intro}>
            <p className={s.label}>{ready?.model?'Your ordering assistant':'Genie status'}</p>
            <h1>{view.title}</h1>
            <p>{view.detail}</p>
            {availability.kind==='signedOut'&&<Link href="/account">Log in or sign up</Link>}
            {ready?.model&&<div className={s.chips} aria-label="Try asking">{suggestions.map(text=>
              <button type="button" key={text} disabled={!canChat} onClick={()=>void send(text)}>{text}</button>)}</div>}
          </div>}
          {rows.map((r,i)=>{
            if (r.type==='order') return <OrderTracker key={i} id={r.order_id}/>
            if (r.type==='trace') return <div className={s.trace} data-status={r.status} key={i}><code>{r.tool}</code><span>{status[r.status]}</span></div>
            if (r.type==='choices') return <ol className={s.choices} key={i}>{r.choices.map(c=>
              <li key={c.id}><strong>{c.name}</strong><span className={s.price}>{money(c.price)}</span>
                <small>{c.id} · {c.restaurant} · Spice {c.spice}/5{c.eta!==null && ' · About '+c.eta+' min'}</small>
                <small>{labels[c.veg]} · {c.allergens.length?'Tagged '+tags(c.allergens):'No allergen tags listed'}</small>
                {ready?.model&&<button type="button" disabled={!canChat} aria-label={'Add '+c.name+' to cart'} onClick={()=>void send('add 1 '+c.id)}>Add</button>}
              </li>)}</ol>
            if (r.type==='preview') return <article className={s.summary} key={i}>
              <h2>{r.again?'Confirm again':'Review your order'}</h2>
              {r.summary.items.map(item=><div className={s.line} key={item.dish_id}><span>{item.quantity} × {item.name}</span><b>{money(item.line_total)}</b></div>)}
              <div className={s.line}><strong>Total</strong><strong>{money(r.summary.total)}</strong></div>
              <p>{r.summary.address} · About {r.summary.eta} min</p>
              {r.summary.closing && <ClosingNote closing={r.summary.closing}/>}
              {r.summary.reasons.length>0 && <p className={s.warning}>This is {r.summary.reasons.map(reason=>reasons[reason]).join(' and ')}.</p>}
              <ul aria-label="Checks for this review">{checkLines(r.checks).map((line,j)=><li key={j}><small>{line}</small></li>)}</ul>
              <small>Valid until {new Date(r.summary.expires).toLocaleTimeString()}</small>
              {i===lastPreview&&previewOpen&&ready?.model&&<div className={s.actions}>
                <button type="button" disabled={!canChat} onClick={()=>void send('yes')}>{r.again?'Confirm again':'Place order'} · {money(r.summary.total)}</button>
                <button type="button" className={s.secondary} disabled={!canChat} onClick={()=>void send('no')}>Cancel</button>
              </div>}
            </article>
            return <p key={i} className={r.type==='user'?s.user:s.reply}>{r.text}</p>
          })}
          {/* R35: 1–3 predicted next prompts under the latest reply; a tap sends exactly that text.
              R37: while an order review waits they are Yes / No, the same consent words the card's buttons send. */}
          {canChat&&!shown.warning&&rows.at(-1)?.type!=='user'&&rows.some(r=>r.type==='user')&&(ready?.next?.length??0)>0&&
            <div className={s.chips} aria-label="Suggested next">{ready!.next!.map(text=>
              <button type="button" key={text} onClick={()=>void send(text)}>{text}</button>)}</div>}
          {shown.warning && <p role="alert" className={s.warning}>{WARNINGS[shown.warning]}</p>}
        </div>
        <div className={s.composer}>
          {ready?.model&&cart?.restrictions.chat.unverified&&!cart.restrictions.chat.clarifyRequest&&<div className={s.paused} role="note">
            <span>Ordering is paused in this chat. Remove items, view your cart, or start fresh.</span>
            <button type="button" disabled={busy} onClick={newChat}>Start new chat</button>
          </div>}
          <form onSubmit={submit}>
            <input aria-label="Message Genie" disabled={busy||!ready?.model} value={message} maxLength={1000}
              placeholder={busy?'Checking with Twiggy…':ready?.model?'Ask for a dish, a budget or “checkout”':'Chat unavailable'} onChange={e=>setMessage(e.target.value)}/>
            <button disabled={!message.trim()||busy||!ready?.model}>Send ↑</button>
          </form>
          <div role="status" className={s.notice}>{view.notice}</div>
        </div>
      </section>
      <aside className={s.cart} aria-label="Server cart">
        <div className={s.line}><h2>Your cart</h2>
          {availability.kind!=='signedOut'&&availability.kind!=='origin'&&
            <button type="button" className={s.link} disabled={busy} onClick={()=>void send('')}>Refresh</button>}</div>
        {!cart?<p className={s.empty}>{view.cart||'Checking your cart…'}</p>:<>
          {!cart.items.length && <p className={s.empty}>Your cart is empty.</p>}
          {cart.items.map(item=><div className={s.line} key={item.dish_id}>
            <span className={s.item}>{item.name}<small>{money(item.unit_price)} each{itemsBlocked&&cart.restrictions.blockedItems.includes(item.dish_id)&&<b className={s.flag}> · can’t be ordered</b>}</small></span>
            {ready?.model?<span className={s.stepper}>
              <button type="button" disabled={!canChat} aria-label={(item.quantity>1?'Decrease ':'Remove ')+item.name}
                onClick={()=>void send(item.quantity>1?'set '+item.dish_id+' to '+(item.quantity-1):'remove '+item.dish_id)}>−</button>
              <output aria-label={'Quantity of '+item.name}>{item.quantity}</output>
              <button type="button" disabled={!canChat||item.quantity>=50} aria-label={'Increase '+item.name}
                onClick={()=>void send('set '+item.dish_id+' to '+(item.quantity+1))}>+</button>
            </span>:<span>× {item.quantity}</span>}
            <strong>{money(item.line_total)}</strong></div>)}
          <div className={s.total}><span>Total</span><b>{money(cart.total)}</b></div>
          <p className={cart.total>cart.budget?s.over:s.meta}>Default budget {money(cart.budget)} · {cart.total>cart.budget?money(cart.total-cart.budget)+' over':money(cart.budget-cart.total)+' left'}</p>
          {cart.restrictions.chat.cap!==null&&<p className={cart.total>cart.restrictions.chat.cap?s.over:s.meta}>
            {cart.restrictions.chat.cap<0?'Chat spending limit: no order fits':'Chat spending limit '+money(cart.restrictions.chat.cap)}</p>}
          {ready?.model&&ready.checkout&&cart.items.length>0&&<button type="button" className={cart.blocked?s.ghost:s.primary} disabled={!canChat} onClick={()=>void send('checkout')}>Review order</button>}
          <Status cart={cart} caps={{chat:!!ready?.model,checkout:!!ready?.model&&!!ready.checkout}}/>
          <Restrictions cart={cart}/>
        </>}
        {ready?.model&&<button type="button" className={s.ghost} disabled={busy} onClick={newChat}>Start new chat</button>}
        {ready?.model&&ready.checkout&&<details className={s.fold} aria-label="Order suggestions">
          <summary>Suggestions and memory <span className={s.pill} data-on={ready.useHistory||undefined}>Order history · {ready.useHistory?'On':'Off'}</span></summary>
          <p>When order history is on, Genie remembers up to five new orders for suggestions, also in later sessions. Turning it off clears this list and keeps your orders and restrictions.</p>
          <button type="button" className={s.link} disabled={busy} onClick={()=>void send(ready.useHistory?'stop using order history':'use order history')}>
            {ready.useHistory?'Turn off and clear list':'Use order history'}</button>
          <p>Likes, dislikes and spice level are remembered too.</p>
          <button type="button" className={s.link} disabled={busy} onClick={()=>void send('reset tastes')}>Reset likes, dislikes and spice preferences</button>
        </details>}
        {cart&&<>
          {ready?.model&&<p className={s.note}>Depending on server configuration, chat messages may be sent to an external AI model provider; don’t include personal or health details.</p>}
          <details className={s.fold}>
            <summary>More about this panel</summary>
            <p>{ready?.model&&'Refreshing clears approvals. Chat understands English and some Hinglish. '}Save restrictions in your profile. Menu tags cannot verify kitchen cross-contact.</p>
            <p>{CHAT_NOTICE.scope}</p>
            <p>Orders are simulated. Cart from view_cart · revision {cart.version}.</p>
          </details>
        </>}
      </aside>
    </div>
  </main>
}
