'use client'

import Link from 'next/link'
import {useEffect,useEffectEvent,useRef,useState,useSyncExternalStore,type FormEvent} from 'react'
import {PREVIEW_ALL, type Cart} from '../../../src/agent/contract.ts'
import {cartFrame,presentation,type Availability} from '../../../src/agent/availability.ts'
import {accountChanged,begin,calmTurn,cartNotes,cartSaid,checkLines,commandLabel,DEADLINE,empty,friendly,groupRows,holds,profileChanged,receive,replyBlocks,request,SESSION_CHANNEL,sessionGuard,settle,stepText,stopped,stoppedText,stopSynced,WARNINGS,closingText,type Shown,type TraceRow,type Update} from './view.ts'
import {CHAT_NOTICE,panelStatus,tagNotice,type Caps} from '../allergyNotice.ts'
import {noticeKind,type Notice} from '../session.ts'
import {OrderTracker} from '../OrderTracker.tsx'
import {ReviewOrder} from './ReviewOrder.tsx'
import {reviewState} from './review.ts'
import s from './genie.module.css'
import {OTHER_STARTERS} from '../../../src/agent/starters.ts'
import {ThemeToggle} from '../../ThemeToggle.tsx'
import {MainNav} from '../MainNav.tsx'
import {Icon,type IconName} from '../../icons.tsx'
import {bestVoice,DEFAULT_VOICE_PREFS,installedVoices,naturalSupport,readVoicePrefs,recognitionCtor,speakable,voiceAction,VOICE_NOTE,VOICE_PREFS_KEY,type NaturalSupport,type Recognition,type VoicePrefs} from './voice.ts'
import {createNaturalVoice,naturalCached,type NaturalVoice} from './naturalVoice.ts'
import {VoiceOffer,VoicePlaying,VoiceSettings} from './VoicePanel.tsx'
import {GROUP_LINK_KEY} from '../group/link.ts'
import {BudgetBar,saveBudget} from './BudgetBar.tsx'
import {AddedBanner,CancelGroup,CancelledNote,GroupDetails,ModeSwitch,NAME_KEY,useHostGroup} from './GroupPanel.tsx'
import {ProfileBadge,useMe,Who} from '../group/People.tsx'
import {addedBy} from '../group/live.ts'
import {reorderLines} from '../orders/list.ts'
import type {OrderEntry} from '../../../src/domain/orders.ts'

const money=(n:number)=>'₹'+n.toLocaleString('en-IN')
const reasons:Record<string,string>={ABOVE_2000:'above ₹2,000',OVER_BUDGET:'above your default budget'}
const status={calling:'In progress',ok:'Done',refused:'Declined',unknown:'Not confirmed'}
// R41: each real MCP tool gets one outline icon. Only tools that actually ran are drawn (from the streamed trace).
const stepIcon:Record<TraceRow['tool'],IconName>={search_restaurants:'search',get_menu:'utensils',add_to_cart:'cart',view_cart:'cart',
  preview_order:'receipt',place_order:'clipboardCheck',track_order:'package',cancel_order:'circleX'}
const spiceWord=(n:number)=>n<=0?'Not spicy':n<=2?'Mild':n===3?'Medium':'Spicy'
const labels={veg:'Vegetarian',nonveg:'Non-vegetarian',egg:'Contains egg',eggetarian:'Eggetarian',jain:'Jain'}
const tags=(values:string[])=>values.map(v=>v.replaceAll('_',' ')).join(', ')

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
    <div className={s.factsHead}><h3><Icon name="shield" size={15}/> Applied to suggestions</h3><Link href="/account" className={s.small}>Edit profile</Link></div>
    <dl>
      <dt>Diet</dt><dd><Icon name="leaf" size={14} className={s.factIcon}/>{labels[saved.diet]} <small>· profile</small></dd>
      <dt>Allergens</dt><dd><Icon name="alert" size={14} className={s.factIcon}/>{saved.allergens.length?tags(saved.allergens):'None saved'}{saved.allergens.length>0&&<small> · profile</small>}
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
    <Icon name="clock" size={15}/> {closingText(closing,left)}</p>
}

// Browser capabilities never change while the page is open, so useSyncExternalStore needs no subscription.
const noop=()=>()=>{}

// R41: a turn's tool calls as one compact activity block. While a step runs the steps are listed with a spinner;
// once all have finished it folds into one line ("Searched restaurants · Checked your cart") that expands to the
// technical view (MCP tool name and status). Nothing is drawn for a step that did not stream from the server.
function Activity({steps}:{steps:TraceRow[]}) {
  const running=steps.some(t=>t.status==='calling')
  const problem=steps.some(t=>t.status==='refused'||t.status==='unknown')
  const list=<ul className={s.stepList}>{steps.map((t,i)=><li key={i} data-status={t.status}>
    <Icon name={t.status==='calling'?'loader':stepIcon[t.tool]??'sparkles'} size={15} className={t.status==='calling'?s.spin:undefined}/>
    <span>{stepText(t)}</span><code>{t.tool}</code><span className={s.stepState}>{status[t.status]}</span></li>)}</ul>
  if (running) return <div className={s.activity} data-running="">{list}</div>
  const said=[...new Set(steps.map(stepText))]
  return <details className={s.activity} data-problem={problem||undefined}>
    <summary><Icon name={problem?'alert':'check'} size={15} className={problem?s.iconWarn:s.iconOk}/>
      <span className={s.activityText}>{said.join(' · ')}</span>
      <span className={s.activityCount}>{steps.length===1?'1 step':steps.length+' steps'}</span>
      <Icon name="chevronDown" size={15} className={s.chev}/></summary>
    {list}
  </details>
}

export default function Genie() {
  const [shown,setShown]=useState<Shown>(empty)
  const {rows,cart}=shown
  // R41: dish names for the bubbles of button commands ("add 1 D0801" is shown as "Add Dal Makhani").
  const names=new Map<string,string>([...rows.flatMap(r=>r.type==='choices'?r.choices.map(c=>[c.id,c.name] as [string,string]):[]),
    ...(cart?.items.map(i=>[i.dish_id,i.name] as [string,string])??[])])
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
  // R59: Stop. working: the message in flight (Stop shows only for a message, never for the read-only sync); stopping
  // marks that this request was aborted by Stop, so its end resyncs instead of being ignored.
  const [working,setWorking]=useState('')
  const stopping=useRef(false)
  const quiet=useRef(false)
  /** keep: a read-only resync that keeps the transcript (after Stop); a busy server answer is returned, not shown. */
  async function send(text:string,label?:string,from?:'review',keep=false) {
    if (text && !ready?.model) return null
    const turn=guard.begin()
    if (!turn) return null
    setBusy(true);setWorking(text)
    setShown(old=>keep?{...old,from:old.rows.length,turnCart:null}:begin(old,text,label??commandLabel(text,names)))
    if (!keep) setMessage('')
    if (!text&&!keep) setAvailability({kind:'checking',ready:null})
    // Bounded: a stream that never ends settles as interrupted. A failed message keeps only this turn's
    // streamed outcome and warns; account failures clear everything. Nothing is retried.
    const result=await request({fetch:(input,init)=>fetch(input,init),message:text,cursor:ready?.cursor??'',...(from?{from}:{}),
      signal:turn.signal,deadlineMs:text?DEADLINE.message:DEADLINE.sync,current:turn.current,
      receive:event=>{
        // R43: the server closes the host's group link when an order is placed; forget it in this tab too.
        if (event.type==='order') sessionStorage.removeItem(GROUP_LINK_KEY)
        setShown(old=>receive(old,event))
      }})
    turn.end()
    if (!result) {
      if (stopping.current) {stopping.current=false;setBusy(false);setWorking('');void afterStop()}
      return null
    }
    // A resync that met the stopped turn still finishing (409) or a dropped connection is retried by afterStop.
    if (keep&&result.kind!=='ready') {setBusy(false);setWorking('');return result}
    setShown(old=>settle(old,text,result))
    if (result.kind==='ready'&&result.ready.starters?.length) setStarters(result.ready.starters)
    setAvailability(result)
    setBusy(false);setWorking('')
    return result
  }
  // R63: cart + and −, Refresh cart and the budget's Apply change the cart without adding a chat turn to the screen.
  // latest: what the newest render showed, for requests that run after a click's render (the debounced flush below).
  const latest=useRef<{cart:Cart|null,cursor:string,reviewOpen:boolean}>({cart:null,cursor:'',reviewOpen:false})
  const [cartBusy,setCartBusy]=useState(false)
  const silent=useRef(false)
  /** The same exact command or read-only sync as a message, with every server check. Only the cart (and any note from
   *  cartNotes) appears, unless the turn needs the person (calmTurn): then it is shown like a typed message. */
  async function quietly(text:string,why:'cart'|'budget',want:((c:Cart|null)=>boolean)|null) {
    if (text&&!ready?.model) return null
    const turn=guard.begin()
    if (!turn) return null
    const before=latest.current.cart,reviewOpen=latest.current.reviewOpen
    silent.current=true;setBusy(true);setCartBusy(true)
    const events:Update[]=[]
    const result=await request({fetch:(input,init)=>fetch(input,init),message:text,cursor:latest.current.cursor,
      signal:turn.signal,deadlineMs:text?DEADLINE.message:DEADLINE.sync,current:turn.current,
      receive:event=>{events.push(event);if (event.type==='cart') setShown(old=>({...old,cart:event.cart,turnCart:event.cart}))}})
    turn.end()
    if (!result) {silent.current=false;setBusy(false);setCartBusy(false);return null}
    const last=events.findLast(e=>e.type==='cart')
    const after=last?.type==='cart'?last.cart:before
    const calm=calmTurn(events,result,want)
    silent.current=calm
    if (result.kind==='ready') latest.current={...latest.current,cart:after,cursor:result.ready.cursor}
    if (calm) {
      setShown(old=>({...old,rows:[...old.rows,...cartNotes(before,after,reviewOpen,why)],warning:text?null:old.warning==='uncertain'?'reloaded':old.warning}))
      // The chips under the last reply stay, unless they answered a review this change closed.
      setAvailability(a=>{
        if (result.kind!=='ready'||!a.ready||reviewOpen) return result
        const rest={...result.ready};delete rest.next;delete rest.guess
        return {...result,ready:{...rest,...(a.ready.next?{next:a.ready.next}:{}),...(a.ready.guess?{guess:a.ready.guess}:{})}}
      })
    } else {
      setShown(old=>{
        let shownNow=text?begin(old,text,commandLabel(text,names)):{...old,from:old.rows.length,turnCart:null}
        for (const e of events) shownNow=receive(shownNow,e)
        return settle(shownNow,text,result)
      })
      setAvailability(result)
    }
    setBusy(false);setCartBusy(false)
    return {calm,cart:after}
  }
  // R63: quantities asked for with + and − that the server hasn't confirmed yet. Clicks less than 400 ms apart become
  // one request with the final quantity, so repeated clicks are never lost while a request runs.
  const [wants,setWants]=useState<Record<string,number>>({})
  const wanted=useRef<Record<string,number>>({})
  const flushTimer=useRef<ReturnType<typeof setTimeout>|null>(null)
  const flushing=useRef(false)
  const resync=useRef(false)
  const [cartSay,setCartSay]=useState('')
  const cartTitle=useRef<HTMLHeadingElement>(null)
  function setWanted(next:Record<string,number>) {wanted.current=next;setWants(next)}
  function step(dish:string,quantity:number,delta:number) {
    const next=Math.max(0,Math.min(50,(wanted.current[dish]??quantity)+delta))
    setWanted({...wanted.current,[dish]:next})
    if (flushTimer.current) clearTimeout(flushTimer.current)
    flushTimer.current=setTimeout(()=>{flushTimer.current=null;void flush()},400)
  }
  async function flush() {
    if (flushing.current) return
    flushing.current=true
    try {
      for (;;) {
        const now=latest.current.cart
        const has=(dish:string)=>now?.items.find(i=>i.dish_id===dish)?.quantity??0
        const entry=Object.entries(wanted.current).find(([dish,q])=>has(dish)!==q)
        if (!entry) {if (Object.keys(wanted.current).length) setWanted({});return}
        const [dish,quantity]=entry
        const name=now?.items.find(i=>i.dish_id===dish)?.name??'Item'
        const r=await quietly(quantity>0?'set '+dish+' to '+quantity:'remove '+dish,'cart',holds(dish,quantity))
        if (!r) return // another request holds the session: the effect below sends this when it ends
        // A removed line takes its buttons with it: focus goes to the cart heading, not to the page body.
        if (!r.cart?.items.some(i=>i.dish_id===dish)) requestAnimationFrame(()=>{const a=document.activeElement;if (!a||a===document.body) cartTitle.current?.focus()})
        const {[dish]:sent,...rest}=wanted.current
        // The server said something (a question, a refusal): it is in the chat, and the cart shows the server's answer.
        if (!r.calm) {setWanted(rest);setCartSay('');continue}
        if (sent===quantity) setWanted(rest) // otherwise a newer click is waiting, and the loop sends it
        setCartSay(cartSaid(r.cart,dish,name))
      }
    } finally {flushing.current=false}
  }
  const afterBusy=useEffectEvent(()=>{
    if (resync.current) {resync.current=false;void quietly('','budget',null);return}
    if (!flushTimer.current&&Object.keys(wanted.current).length) void flush()
  })
  useEffect(()=>{if (!busy) afterBusy()},[busy])
  function refreshQuietly() {void quietly('','cart',null)}
  function stopTurn() {
    if (!working||stopping.current) return
    stopping.current=true;quiet.current=true
    if (!guard.stop()) {stopping.current=false;return}
    hush()
  }
  // After Stop: what streamed stays, a running step shows as not confirmed, and the cart and session are re-read from
  // the server (the stopped turn may still be finishing there, so a busy answer is retried a few times).
  async function afterStop() {
    setShown(old=>stopped(old))
    for (const wait of [250,600,1200,2500,4000]) {
      await new Promise(r=>setTimeout(r,wait))
      const r=await send('',undefined,undefined,true)
      if (r?.kind==='ready') {setShown(old=>stopSynced(old,true));quiet.current=false;return}
      if (r&&r.kind!=='stale'&&r.kind!=='interrupted') break
    }
    setShown(old=>stopSynced(old,false));quiet.current=false
  }
  // Escape stops too (the message box is disabled while Genie works, so this listens on the window).
  const onEscape=useEffectEvent((e:KeyboardEvent)=>{if (e.key==='Escape'&&working&&!e.defaultPrevented) stopTurn()})
  useEffect(()=>{if (!working) return;const f=(e:KeyboardEvent)=>onEscape(e);window.addEventListener('keydown',f);return ()=>window.removeEventListener('keydown',f)},[working])
  const sync=useEffectEvent(()=>void send(''))
  // R58: while a group link is open, friends' changes refresh this cart on their own (a read-only request that never
  // runs a turn or touches options and approvals) and appear in the chat as short activity lines.
  const epoch=useRef(0)
  const refreshing=useRef(false)
  async function refreshCart() {
    if (busy||refreshing.current) return
    refreshing.current=true
    const at=epoch.current
    try {
      const res=await fetch('/api/chat',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'refresh=cart',cache:'no-store',redirect:'error'})
      const body:unknown=res.ok?await res.json():undefined
      const next=cartFrame(body)
      // R58: the server recorded that this page has seen the new cart and issued a new cursor (any open review was for
      // the old cart and is gone); the next message uses it.
      const cursor=(body as {cursor?:unknown}|undefined)?.cursor
      if (next&&at===epoch.current) {
        setShown(old=>old.cart&&next.version<old.cart.version?old:{...old,cart:next})
        if (typeof cursor==='string'&&/^[0-9a-f-]{36}$/.test(cursor)) setAvailability(a=>a.ready?{...a,ready:{...a.ready,cursor}}:a)
      }
    } catch { /* the next check tries again */ }
    finally { refreshing.current=false }
  }
  const me=useMe()
  const group=useHostGroup({enabled:!!ready?.model&&!!ready.checkout,cartVersion:cart?.version,cartItems:cart?.items.length??0,
    name:(typeof window==='undefined'?'':localStorage.getItem(NAME_KEY))||me?.name||'',onStale:()=>void refreshCart(),
    onActivity:changes=>{
      const others=changes.filter(c=>!c.you).map(c=>c.text)
      if (others.length) setShown(old=>({...old,rows:[...old.rows,...others.map(text=>({type:'group' as const,text}))]}))
    }})
  // R58: the inline "Increase budget" saves this person's own profile budget, then resyncs the cart with it.
  // The confirmation lives here, not in BudgetBar: the resync redraws the cart panel, which would drop it.
  const [budgetSaved,setBudgetSaved]=useState<number|null>(null)
  async function applyBudget(amount:number) {
    const problem=await saveBudget(amount)
    // R63: a quiet resync (new cursor and cart for the new profile version) that keeps the conversation on screen.
    if (!problem) { setBudgetSaved(amount); if (!await quietly('','budget',null)) resync.current=true }
    return problem
  }
  // An account change or a saved profile (same account) both invalidate anything shown or in flight (R21, R25).
  const accountChange=useEffectEvent((kind:Notice)=>{
    guard.change()
    setBusy(false)
    setShown(kind==='profile'?profileChanged():accountChanged())
    epoch.current++ // R58: a cart refresh already in flight belongs to the old account or profile and is dropped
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
  // R42 (bonus X1): voice in and out. Feature-detected in the browser; nothing is shown where it is unsupported.
  const canListen=useSyncExternalStore(noop,()=>!!recognitionCtor(window),()=>false)
  const canSpeak=useSyncExternalStore(noop,()=>'speechSynthesis' in window,()=>false)
  const [listening,setListening]=useState(false)
  const [aloud,setAloud]=useState(false)
  const [voiceNote,setVoiceNote]=useState('')
  // R50: the natural voice (Kokoro, in the browser) after the person agrees to its download; otherwise the device voice.
  // R55 (designs A–D): the speaker button in the composer opens the first-time offer (C) or the compact settings (D);
  // the playing strip (B) shows while a reply is read. The choice, speed and "offer seen" stay in this browser only.
  const natural=useSyncExternalStore(noop,()=>naturalSupport(window as never),()=>'no' as NaturalSupport)
  type VoiceMode={kind:'device'}|{kind:'loading',loaded:number,total:number,cached:boolean}|{kind:'natural'}
  const [voice,setVoice]=useState<VoiceMode>({kind:'device'})
  const [panel,setPanel]=useState<'none'|'offer'|'settings'>('none')
  // Where the offer was opened from: "Not now" turns the standard voice on only after a tap on the speaker itself.
  const offerFrom=useRef<'speaker'|'settings'>('speaker')
  const [prefs,setPrefs]=useState<VoicePrefs>(()=>{try {return readVoicePrefs(localStorage.getItem(VOICE_PREFS_KEY))} catch {return DEFAULT_VOICE_PREFS}})
  const [cached,setCached]=useState(false)
  const [talking,setTalking]=useState(false)
  const [devTalking,setDevTalking]=useState(false)
  const [held,setHeld]=useState(false)
  const [played,setPlayed]=useState<{elapsed:number,total:number|null}>({elapsed:0,total:null})
  const devClock=useRef({start:0,pausedAt:0,pausedFor:0,id:0})
  const engine=useRef<NaturalVoice|null>(null)
  const lastSaid=useRef('')
  const aloudButton=useRef<HTMLButtonElement>(null)
  const recognition=useRef<Recognition|null>(null)
  // R61: the newest reply asked for while the downloaded natural voice is still starting; it is read when the voice is ready.
  const pendingSay=useRef('')
  const wasBusy=useRef(false)
  function savePrefs(change:Partial<VoicePrefs>) {
    setPrefs(p=>{const next={...p,...change};try {localStorage.setItem(VOICE_PREFS_KEY,JSON.stringify(next))} catch {/* private mode */};return next})
  }
  function speak(text:string) {
    if (!text) return
    lastSaid.current=text;setHeld(false);setPlayed({elapsed:0,total:null})
    if (voice.kind==='natural'&&engine.current) engine.current.speak(text,prefs.speed)
    // R61: while the downloaded natural voice starts (from this device's cache), wait for it, not the browser voice.
    else if (voice.kind==='loading'&&voice.cached) pendingSay.current=text
    else deviceSpeak(text)
  }
  function deviceSpeak(text:string) {
    if (!canSpeak) return
    const u=new SpeechSynthesisUtterance(text);u.lang='en-IN';u.rate=prefs.speed
    // R49: choose the most natural installed English voice (the default is often the robotic one).
    const v=bestVoice(installedVoices(window.speechSynthesis));if (v) {u.voice=v;u.lang=v.lang}
    // Only the newest utterance may end the playing strip (cancel() ends the previous one late).
    const id=++devClock.current.id
    u.onstart=()=>{if (id===devClock.current.id) {devClock.current={...devClock.current,start:performance.now(),pausedFor:0,pausedAt:0};setDevTalking(true)}}
    u.onend=u.onerror=()=>{if (id===devClock.current.id) setDevTalking(false)}
    window.speechSynthesis.cancel();window.speechSynthesis.speak(u)
  }
  function hush() {engine.current?.stop();devClock.current.id++;setDevTalking(false);setHeld(false);if (canSpeak) window.speechSynthesis.cancel()}
  function togglePause() {
    const c=devClock.current
    if (held) {
      if (talking) engine.current?.resume()
      else {c.pausedFor+=performance.now()-c.pausedAt;window.speechSynthesis.resume()}
      setHeld(false)
    } else {
      if (talking) engine.current?.pause()
      else {c.pausedAt=performance.now();window.speechSynthesis.pause()}
      setHeld(true)
    }
  }
  const playing=talking||devTalking
  useEffect(()=>{
    if (!playing) return
    const tick=setInterval(()=>{
      if (talking&&engine.current) setPlayed(engine.current.timing())
      else if (!held) {const c=devClock.current;setPlayed({elapsed:(performance.now()-c.start-c.pausedFor)/1000,total:null})}
    },250)
    return ()=>clearInterval(tick)
  },[playing,talking,held])
  function stopNatural() {engine.current?.dispose();engine.current=null;pendingSay.current='';setTalking(false);setHeld(false);setVoice({kind:'device'})}
  function dropNatural(note:string) {
    stopNatural();setPanel(p=>p==='offer'?'none':p)
    setAloud(canSpeak);setVoiceNote(canSpeak?note:note.replace(/,? so Genie (?:is using|switched to) your device’s voice/,''))
  }
  function startNatural(fromCache:boolean) {
    engine.current?.dispose()
    const e=createNaturalVoice({
      progress:(loaded,total)=>setVoice(v=>v.kind==='loading'?{...v,loaded,total}:v),
      ready:()=>{setVoice({kind:'natural'});setCached(true);setAloud(true);setPanel(p=>p==='offer'?'none':p)
        if (pendingSay.current) {e.speak(pendingSay.current,prefs.speed);pendingSay.current=''}
        setVoiceNote(fromCache?'':'Natural voice ready. Replies are read on this device.')
        if (!fromCache&&(!document.activeElement||document.activeElement===document.body||document.activeElement.closest('[aria-labelledby="voice-panel-title"]'))) aloudButton.current?.focus()},
      failed:()=>{pendingSay.current='';dropNatural('The natural voice couldn’t load, so Genie is using your device’s voice.')},
      slow:()=>{dropNatural('This device is slow with the natural voice, so Genie switched to your device’s voice.');deviceSpeak(lastSaid.current)},
      speaking:on=>{setTalking(on);if (!on) setHeld(false)}})
    engine.current=e;setVoice({kind:'loading',loaded:0,total:0,cached:fromCache});e.load()
  }
  // Turn voice responses on with the chosen voice. The natural voice needs its download first: that is the offer (C).
  function turnOn(choice:VoicePrefs['voice']=prefs.voice,from:'speaker'|'settings'='settings') {
    if (choice==='natural'&&natural==='yes') {
      if (cached) {startNatural(true);return}
      offerFrom.current=from;setPanel('offer');return
    }
    if (!canSpeak) return
    stopNatural();setAloud(true)
  }
  function turnOff() {hush();stopNatural();setAloud(false)}
  function onSpeaker() {
    if (panel!=='none') {closeVoice();return}
    // C: the first tap where the natural voice can run, until the offer has been answered once.
    if (!aloud&&voice.kind!=='loading'&&natural==='yes'&&!cached&&!prefs.offered&&prefs.voice==='natural') {offerFrom.current='speaker';setPanel('offer');return}
    setPanel('settings')
  }
  function chooseVoice(v:VoicePrefs['voice']) {
    savePrefs({voice:v})
    if (v==='device') {if (voice.kind!=='device') {stopNatural();if (aloud&&canSpeak) setAloud(true)};return}
    if (aloud||!cached) turnOn('natural','settings')
  }
  function offerLater() {
    savePrefs({voice:'device',offered:true})
    if (offerFrom.current==='speaker') {
      setPanel('none')
      if (canSpeak) {setAloud(true);setVoiceNote('Using your browser’s voice. You can download the natural voice any time in voice settings.')}
      aloudButton.current?.focus()
    } else setPanel('settings')
  }
  function offerDownload() {savePrefs({voice:'natural',offered:true});startNatural(false)}
  function closeVoice() {
    // R61: only the offer's "Cancel download" stops a load; closing the settings panel (×, Escape or the speaker) keeps
    // the voice setting as it is, including a natural voice that is starting from this device's cache.
    if (voice.kind==='loading'&&panel==='offer') stopNatural()
    setPanel(panel==='offer'&&offerFrom.current==='settings'?'settings':'none')
    if (panel!=='offer'||offerFrom.current!=='settings') aloudButton.current?.focus()
  }
  useEffect(()=>{if (natural==='yes') void naturalCached().then(setCached)},[natural])
  useEffect(()=>()=>{engine.current?.dispose()},[])
  // R61: a reply is read only while voice responses are on, whether the message was typed or spoken. (A spoken message
  // used to be read back even with voice responses off, and then always by the browser voice, because the natural
  // voice is only started while voice responses are on.)
  const speakTurn=useEffectEvent(()=>{
    if (quiet.current) return // R59: a stopped turn (and its resync) is not read aloud
    if (silent.current) {silent.current=false;return} // R63: a quiet cart change has nothing new to read
    if (aloud) speak(speakable(rows.slice(shown.from)))
  })
  useEffect(()=>{if (wasBusy.current&&!busy) speakTurn();wasBusy.current=busy},[busy])
  function listen() {
    if (recognition.current) {recognition.current.stop();return}
    const Ctor=recognitionCtor(window)
    if (!Ctor||busy) return
    hush()
    const r=new Ctor();r.lang='en-IN';r.interimResults=true;r.continuous=false;r.maxAlternatives=1
    let heard='';let failed=false
    r.onresult=e=>{heard=Array.from(e.results,x=>x[0].transcript).join('').trim();setMessage(heard)}
    r.onerror=e=>{failed=true;setVoiceNote(e.error==='not-allowed'||e.error==='service-not-allowed'?'Microphone access is blocked. Allow it in the browser, or type instead.':
      e.error==='no-speech'?'I didn’t hear anything. Tap the microphone and try again.':'Voice input stopped. You can type instead.')}
    r.onend=()=>{
      recognition.current=null;setListening(false)
      if (failed) return
      const act=voiceAction(heard,previewOpen)
      if (act==='send') {setVoiceNote('');void send(heard)}
      else if (act==='review') setVoiceNote('Check the words, then tap Send. Spoken replies never confirm or cancel an order by themselves.')
      else setVoiceNote('I didn’t catch that. Tap the microphone and try again.')
    }
    recognition.current=r;setListening(true);setVoiceNote('Listening… '+VOICE_NOTE)
    try {r.start()} catch {recognition.current=null;setListening(false);setVoiceNote('Voice input could not start. You can type instead.')}
  }
  // Chrome fills the voice list asynchronously: ask once early so the first reply can use the chosen voice.
  useEffect(()=>{if (!('speechSynthesis' in window)) return;const warm=()=>{installedVoices(window.speechSynthesis)};warm()
    window.speechSynthesis.addEventListener?.('voiceschanged',warm);return ()=>window.speechSynthesis.removeEventListener?.('voiceschanged',warm)},[])
  useEffect(()=>()=>{recognition.current?.abort();if ('speechSynthesis' in window) window.speechSynthesis.cancel()},[])
  // R31: a fresh conversation. The server cancels any pending preview and chat-only limits; the cart and profile stay.
  function newChat() {
    if (!window.confirm('Start a new chat? Any order preview waiting for “yes” is cancelled, and restrictions you mentioned only in this chat stop applying. Your cart and saved profile stay.')) return
    setShown(old=>({...old,rows:[],warning:null,from:0}))
    void send('start new chat')
  }
  const lastPreview=rows.findLastIndex(r=>r.type==='preview')
  const previewOpen=lastPreview>=0 && !rows.slice(lastPreview+1).some(r=>r.type==='user'||(r.type==='note'&&r.closes))
  const canChat=!busy && !!ready?.model
  // R59: Review order (?view=review). Opened by the cart's button (openedAt: the row where that press starts) or by any
  // review the chat streams (a typed "checkout"); "Back to chat" closes it at the current row (closedAt), so only a
  // newer review opens it again. Derived from rows, so no effect has to copy state around.
  const [openedAt,setOpenedAt]=useState<number|null>(null)
  const [closedAt,setClosedAt]=useState(0)
  const closedFrom=closedAt<=rows.length?closedAt:0 // a new chat or account change empties the rows
  const reviewFrom=openedAt!==null&&openedAt>=closedFrom?openedAt:lastPreview>=closedFrom&&ready?.checkout?lastPreview:null
  const reviewing=reviewFrom!==null&&!!ready?.model
  const review=reviewing?reviewState(rows,reviewFrom,cart,busy):null
  // An open review is one that can still be placed (a review this page already closed shows "Review latest").
  useEffect(()=>{latest.current={cart,cursor:ready?.cursor??'',reviewOpen:previewOpen||review?.kind==='ready'}})
  function openReview() {
    if (!canChat) return
    setOpenedAt(rows.length)
    void send('checkout','Review order','review')
  }
  function closeReview() {
    setOpenedAt(null);setClosedAt(rows.length)
  }
  // The address bar follows the view, so Back on a phone leaves the review and a reload or link can open it.
  const wasReviewing=useRef(false)
  useEffect(()=>{
    const url=new URL(window.location.href),here=url.searchParams.get('view')==='review'
    if (reviewing&&!wasReviewing.current) {
      if (!here) {url.searchParams.set('view','review');window.history.pushState({review:true},'',url)}
      document.getElementById('review-title')?.focus()
    } else if (!reviewing&&wasReviewing.current&&here) {url.searchParams.delete('view');window.history.replaceState(null,'',url)}
    wasReviewing.current=reviewing
  },[reviewing])
  const onPop=useEffectEvent(()=>{if (reviewing&&new URLSearchParams(window.location.search).get('view')!=='review') closeReview()})
  useEffect(()=>{window.addEventListener('popstate',onPop);return ()=>window.removeEventListener('popstate',onPop)},[])
  // From the group page's "Review and place order" (/genie?view=review): open the review once the session is ready.
  const [askedReview,setAskedReview]=useState(()=>typeof window!=='undefined'&&new URLSearchParams(window.location.search).get('view')==='review')
  const startAsked=useEffectEvent(()=>{
    if (!askedReview||busy||availability.kind==='checking') return
    setAskedReview(false)
    if (ready?.model&&ready.checkout&&cart?.items.length) openReview()
    else {const url=new URL(window.location.href);url.searchParams.delete('view');window.history.replaceState(null,'',url)}
  })
  useEffect(()=>{const id=setTimeout(()=>startAsked(),0);return ()=>clearTimeout(id)},[availability,busy,askedReview])
  // R65 (D-43): Orders' Reorder (/genie?reorder=<order id>). Once the session is ready, one exact command asks Genie to
  // add that order's dishes (for a group order, only the host's own): "reorder <id> 2 D0005 1 D0008". The server reads
  // the order, checks each dish against today's menu and the account's rules, and adds only what passes; the reply says
  // what wasn't added. When every dish is in, Review order opens. Nothing is placed until the person chooses Place order.
  const [askedReorder,setAskedReorder]=useState(()=>typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('reorder'))
  const [reviewWhen,setReviewWhen]=useState<{lines:{dish:string,quantity:number}[],version:number|null}|null>(null)
  const addNote=(text:string)=>setShown(old=>({...old,rows:[...old.rows,{type:'note',text}]}))
  async function reorder(id:string) {
    if (!ready?.model||!ready.checkout) {addNote('Reorder isn’t available here, because ordering is switched off. Nothing was added.');return}
    let order:OrderEntry|undefined
    try {
      const r=await fetch('/api/orders',{cache:'no-store',credentials:'same-origin'})
      if (r.ok) order=((await r.json()) as {orders:OrderEntry[]}).orders.find(o=>o.order_id===id)
    } catch {/* reported below */}
    if (!order) {addNote('I couldn’t find that order in your Orders, so nothing was added.');return}
    const lines=reorderLines(order)
    if (!lines.length) {addNote('Nothing to reorder: every dish in that group order was added by a friend.');return}
    const version=latest.current.cart?.version??null
    const result=await send('reorder '+id+lines.map(l=>' '+l.quantity+' '+l.dish_id).join(''),'Reorder my '+order.restaurant_name+' order')
    if (result?.kind==='ready') setReviewWhen({lines:lines.map(l=>({dish:l.dish_id,quantity:l.quantity})),version})
  }
  // Review order opens on the next idle render (with the latest session cursor), only if the cart holds exactly the
  // dishes asked for: a partial reorder stays in the chat, where Genie's reply says what wasn't added.
  const reviewAfter=useEffectEvent(()=>{
    if (!reviewWhen||busy) return
    const want=reviewWhen
    setReviewWhen(null)
    // Only when this reorder changed the cart (a refusal or "already has items" leaves the version as it was).
    if (cart&&cart.version!==want.version&&cart.items.length===want.lines.length&&want.lines.every(w=>holds(w.dish,w.quantity)(cart))) setAskedReview(true)
  })
  useEffect(()=>{const id=setTimeout(()=>reviewAfter(),0);return ()=>clearTimeout(id)},[reviewWhen,busy,cart])
  const startReorder=useEffectEvent(()=>{
    // A link inside the app may render this page before the address bar changes, so the address bar is read here too.
    const id=askedReorder??new URLSearchParams(window.location.search).get('reorder')
    if (!id||busy||availability.kind==='checking') return
    setAskedReorder(null)
    const url=new URL(window.location.href);url.searchParams.delete('reorder');window.history.replaceState(null,'',url)
    void reorder(id)
  })
  useEffect(()=>{const id=setTimeout(()=>startReorder(),0);return ()=>clearTimeout(id)},[availability,busy,askedReorder])
  // While the review is open, re-read the cart (read-only) so a change elsewhere, such as a friend's dish, shows at once.
  const reviewPoll=useEffectEvent(()=>{if (document.visibilityState==='visible') void refreshCart()})
  useEffect(()=>{if (!reviewing) return;const id=setInterval(()=>reviewPoll(),5000);return ()=>clearInterval(id)},[reviewing])
  const chipsShown=canChat&&!shown.warning&&rows.at(-1)?.type!=='user'&&rows.some(r=>r.type==='user')&&(ready?.next?.length??0)>0
  // R44: the predicted next message, shown greyed in the empty message box; Tab (or →) puts it in the box to edit or send.
  const guess=chipsShown&&ready?.guess&&ready.next?.[0]===ready.guess?ready.guess:null
  const count=cart?.items.reduce((n,i)=>n+i.quantity,0)??0
  // R63: the quantity a line shows: the one asked for with + or −, until the server confirms it.
  const qty=(item:{dish_id:string,quantity:number})=>wants[item.dish_id]??item.quantity
  const cartPending=cartBusy||Object.entries(wants).some(([dish,q])=>(cart?.items.find(i=>i.dish_id===dish)?.quantity??0)!==q)
  // + and − wait only while a typed message or a sync runs; during their own request a click is queued.
  const stepLocked=!ready?.model||(busy&&!cartBusy)
  // R58: group mode turns this cart into the group's cart (at once, before the link exists).
  const groupMode=!!(ready?.model&&ready.checkout&&group.mode==='group')
  const shared=groupMode&&!!group.link&&!!group.group
  // Mark single lines only when specific items are blocked; a chat-wide or allergy pause is explained by its own card.
  const itemsBlocked=!!cart&&panelStatus(cart,{chat:!!ready?.model,checkout:!!ready?.model&&!!ready.checkout})?.label==='Blocked items'
  // R39: the server picks the first chip from what this user's city actually serves (biryani only where it exists).
  // Until it answers, or if it doesn't, the chips skip the food suggestion rather than offer one that may not exist.
  const suggestions=starters??[...OTHER_STARTERS]
  return <main className={s.page}>
    <header><Link href="/" className={s.brand}><span className={s.mark} aria-hidden="true"><Icon name="sparkles" size={16}/></span> <b className={s.name}>Twiggy Genie</b></Link>
      <div className={s.end}><MainNav/>
        <ProfileBadge/><ThemeToggle/></div></header>
    <div className={s.workspace} data-review={reviewing||undefined}>
      {review&&<ReviewOrder state={review} cart={cart} group={groupMode} canAct={canChat}
        addedBy={shared&&group.group?dishId=>(line=>line&&line.added.length>0&&<small className={s.addedBy}>{line.added.map(a=><Who key={a.key} view={group.group!} person={a}/>)}{addedBy(line,group.group!)}</small>)(group.group!.cart.items.find(l=>l.dish_id===dishId)):undefined}
        closing={'summary' in review&&review.summary?.closing?<ClosingNote closing={review.summary.closing}/>:undefined}
        onPlace={again=>void send('yes',again?'Yes, confirm again':'Place order')}
        onReviewAgain={openReview} onBack={closeReview}
        onCancel={()=>{closeReview();void send('no','Cancel the review')}}/>}
      {/* Kept mounted while reviewing (hidden), so the conversation, the message box and voice keep their state. */}
      <section className={s.chat} aria-label="Chat with Genie" hidden={reviewing}>
        {cart&&<a href="#cart" className={s.cartJump}><Icon name="cart" size={16}/> Cart{count?' · '+count+(count===1?' item':' items')+' · '+money(cart.total):' · empty'}</a>}
        <div ref={log} role="log" aria-live="polite" className={s.log}>
          {!rows.some(r=>r.type==='user') && <div className={s.intro}>
            <p className={s.label}><Icon name="sparkles" size={13}/> {ready?.model?'Your ordering assistant':'Genie status'}</p>
            <h1>{view.title}</h1>
            <p>{view.detail}</p>
            {availability.kind==='checking'&&<div className={s.skeleton} aria-hidden="true"><span/><span/><span/></div>}
            {availability.kind==='signedOut'&&<Link href="/account" className={s.cta}>Log in or sign up</Link>}
            {ready?.model&&<div className={s.chips} aria-label="Try asking">{suggestions.map(text=>
              <button type="button" key={text} disabled={!canChat} onClick={()=>void send(text)}>{text}</button>)}</div>}
          </div>}
          {shared&&group.group&&<p className={s.groupPill}><Icon name="users" size={14}/> Group order · {group.group.participants.length} {group.group.participants.length===1?'member':'members'}</p>}
          {groupRows(rows).map(item=>{
            if (item.kind==='activity') return <Activity key={item.key} steps={item.steps}/>
            const {row:r,key:i}=item
            if (r.type==='order') return <OrderTracker key={i} id={r.order_id}/>
            if (r.type==='group') return <p className={s.groupNote} key={i}><Icon name="users" size={14}/>{r.text}</p>
            if (r.type==='stopped') return <p className={s.stopped} key={i} data-synced={r.synced===null?undefined:String(r.synced)}><Icon name="square" size={13}/>{stoppedText(r.synced)}</p>
            if (r.type==='trace') return null
            if (r.type==='choices') return <ol className={s.choices} key={i}>{r.choices.map(c=>
              <li key={c.id} data-dish={c.id}>
                <div className={s.dishTop}><strong>{c.name}</strong><span className={s.price+' num'}>{money(c.price)}</span></div>
                {c.place&&<span className={s.restaurant}>{c.place}</span>}
                <span className={s.dishMeta}>
                  <span><span className={s.veg} data-veg={c.veg==='nonveg'?'non':c.veg==='egg'?'egg':'veg'} aria-hidden="true"/>{labels[c.veg]}</span>
                  <span><Icon name="flame" size={13}/>{spiceWord(c.spice)} {c.spice}/5</span>
                  {c.eta!==null&&<span><Icon name="clock" size={13}/>{c.eta} min</span>}</span>
                <small className={s.tags}>{c.allergens.length?'Allergen tags: '+tags(c.allergens):'No allergen tags listed'}</small>
                {c.hint&&<small className={s.hint}>{c.hint}, though its tags don’t list it</small>}
                {ready?.model&&<button type="button" disabled={!canChat} aria-label={'Add '+c.name+' to cart'} onClick={()=>void send('add 1 '+c.id,'Add '+c.name)}>
                  <Icon name="plus" size={15}/>Add</button>}
              </li>)}</ol>
            if (r.type==='preview') return <article className={s.summary} key={i}>
              <div className={s.cardHead}><Icon name="receipt" size={18}/><h2>{r.again?'Confirm again':'Review your order'}</h2></div>
              <ul className={s.lines}>{r.summary.items.map(item=><li key={item.dish_id}><span>{item.quantity} × {item.name}</span><b className="num">{money(item.line_total)}</b></li>)}</ul>
              <div className={s.totalRow}><strong>Total</strong><strong className="num">{money(r.summary.total)}</strong></div>
              <p className={s.deliver}><Icon name="mapPin" size={15}/> {r.summary.address} · about {r.summary.eta} min</p>
              {r.summary.closing && <ClosingNote closing={r.summary.closing}/>}
              {r.summary.reasons.length>0 && <p className={s.warning}>This is {r.summary.reasons.map(reason=>reasons[reason]).join(' and ')}.</p>}
              <ul className={s.checks} aria-label="Checks for this review">{checkLines(r.checks).map((line,j)=><li key={j}>{line}</li>)}</ul>
              <small className={s.valid}>Valid until {new Date(r.summary.expires).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</small>
              {i===lastPreview&&previewOpen&&ready?.model&&<div className={s.actions}>
                <button type="button" disabled={!canChat} onClick={()=>void send('yes',r.again?'Yes, confirm again':'Place order')}>{r.again?'Confirm again':'Place order'} · {money(r.summary.total)}</button>
                <button type="button" className={s.secondary} disabled={!canChat} onClick={()=>void send('no','Cancel the review')}>Cancel</button>
                {ready.checkout&&<button type="button" className={s.secondary} onClick={()=>{setOpenedAt(null);setClosedAt(0)}}>Open review</button>}
              </div>}
            </article>
            // R63: a short line after a quiet cart or budget change that matters (budget reached, a review closed).
            if (r.type==='note') return <p className={s.cartNote} key={i}><Icon name="wallet" size={14}/>{r.text}</p>
            // data-text keeps the exact text sent or received; the bubble shows the customer-facing version (R41).
            if (r.type==='user') return <p key={i} className={s.user} data-text={r.text}>{r.label??r.text}</p>
            const note=r.note&&<span className={s.tagNote} role="note"><Icon name="warning" size={15}/>{r.note}</span>
            // R64 (D-42): a reply with points is drawn as paragraphs and a real list, so screen readers announce it.
            if (r.text.includes('\n')) return <div key={i} className={`${s.reply} ${s.blocks}`} data-text={r.text}>
              {replyBlocks(friendly(r.text)).map((b,j)=>b.kind==='ul'
                ?<ul key={j} className={s.points}>{b.items.map((item,k)=><li key={k}>{item}</li>)}</ul>
                :<p key={j}>{b.text}</p>)}{note}</div>
            return <p key={i} className={s.reply} data-text={r.text}>{friendly(r.text)}{note}</p>
          })}
          {/* R35: 1–3 predicted next prompts under the latest reply; a tap sends exactly that text.
              R37: while an order review waits they are Yes / No, the same consent words the card's buttons send. */}
          {/* R44: when the AI wrote them, the first chip is its prediction of your next message (also shown in the box). */}
          {chipsShown&&
            <div className={s.chips} aria-label="Suggested next">{ready!.next!.map(text=>
              <button type="button" key={text} className={text===guess?s.likely:undefined}
                // R59: "Preview all items" opens Review order (every line and price, then Place order), not a chat card.
                onClick={()=>{if (text===PREVIEW_ALL&&ready?.checkout&&cart?.items.length) openReview(); else void send(text)}}>
                {text===guess&&<Icon name="sparkles" size={13}/>}{text}</button>)}</div>}
          {shown.warning && <p role="alert" className={s.warning}>{WARNINGS[shown.warning]}</p>}
        </div>
        {/* R61: a faint halo around the composer only while Genie works on a reply, reads one aloud, or listens. */}
        <div className={s.composer} data-active={busy&&!cartBusy||playing||listening||undefined}>
          {ready?.model&&cart?.restrictions.chat.unverified&&!cart.restrictions.chat.clarifyRequest&&<div className={s.paused} role="note">
            <span>Ordering is paused in this chat. Remove items, view your cart, or start fresh.</span>
            <button type="button" disabled={busy} onClick={newChat}>Start new chat</button>
          </div>}
          {playing&&<VoicePlaying paused={held} elapsed={played.elapsed} total={played.total} onPause={togglePause}
            onClose={()=>{hush();setVoiceNote(aloud?'Stopped reading this reply. Voice responses are still on.':'Stopped reading this reply.');aloudButton.current?.focus()}}/>}
          {panel==='offer'&&<VoiceOffer mode={voice.kind==='loading'?'loading':'asking'}
            loaded={voice.kind==='loading'?voice.loaded:0} total={voice.kind==='loading'?voice.total:0}
            onDownload={offerDownload} onLater={offerLater} onClose={closeVoice}/>}
          {panel==='settings'&&<VoiceSettings on={aloud||voice.kind==='loading'} prefs={prefs} natural={natural} cached={cached} canDevice={canSpeak}
            onSwitch={on=>on?turnOn():turnOff()} onVoice={chooseVoice} onSpeed={rate=>{savePrefs({speed:rate});if (playing) {hush();speak(lastSaid.current)}}} onClose={closeVoice}/>}
          <form onSubmit={submit}>
            <div className={s.field}>
              <input aria-label="Message Genie" disabled={busy||!ready?.model} value={message} maxLength={1000}
                aria-describedby={guess&&!message?'genie-guess':undefined}
                placeholder={guess?'':busy?'Genie is working…':ready?.model?'Ask for a dish, a budget or “checkout”':'Chat unavailable'} onChange={e=>setMessage(e.target.value)}
                onKeyDown={e=>{if (guess&&!message&&!e.shiftKey&&!e.altKey&&!e.metaKey&&!e.ctrlKey&&(e.key==='Tab'||e.key==='ArrowRight')) {e.preventDefault();setMessage(guess)}}}/>
              {guess&&!message&&<span className={s.predicted} aria-hidden="true"><span>{guess}</span><kbd>Tab</kbd></span>}
              {guess&&!message&&<span id="genie-guess" className={s.sr}>Suggested next message: {guess}. Press Tab to use it.</span>}
            </div>
            {canListen&&ready?.model&&<button type="button" className={s.mic} disabled={busy&&!listening} aria-pressed={listening}
              aria-label={listening?'Stop listening':'Speak your message'} title={listening?'Stop listening':'Speak your message'} onClick={listen}>
              <Icon name={listening?'square':'mic'} size={18}/></button>}
            {/* R55 (A): voice responses. A tap opens the offer (first time) or the compact settings; the tooltip says the state. */}
            {(canSpeak||natural==='yes')&&ready?.model&&<span className={s.tipWrap}>
              <button type="button" ref={aloudButton} className={s.speaker} data-on={aloud||undefined} data-speaking={playing||undefined}
                aria-haspopup="dialog" aria-expanded={panel!=='none'} aria-busy={voice.kind==='loading'||undefined}
                aria-label={'Voice responses, '+(voice.kind==='loading'?'loading':aloud?'on':'off')} onClick={onSpeaker}>
                <Icon name={aloud||voice.kind==='loading'?'volume':'volumeOff'} size={18}/></button>
              <span role="tooltip" className={s.tip}>Voice responses ({voice.kind==='loading'?'Loading':aloud?'On':'Off'})</span></span>}
            {/* R59: while Genie works on a message, Send becomes Stop (Escape works too). */}
            {busy&&working?<button type="button" className={s.stopButton} onClick={stopTurn} aria-label="Stop Genie’s response" title="Stop (Esc)">
              <Icon name="square" size={15}/>Stop</button>
            :<button disabled={!message.trim()||busy||!ready?.model} className={s.send} title="Send">
              {busy&&!cartBusy?<Icon name="loader" size={18} className={s.spin}/>:<Icon name="arrowUp" size={18}/>}<span className={s.sr}>Send</span></button>}
          </form>
          <div className={s.under}>
            <div role="status" className={s.notice}>{voiceNote||view.notice}</div>
          </div>
        </div>
      </section>
      <aside className={s.cart} aria-label="Server cart" id="cart">
        <div className={s.cartHead}><h2 ref={cartTitle} tabIndex={-1}><Icon name={groupMode?'users':'cart'} size={18}/> {groupMode?'Group cart':'Your cart'}</h2>
          {count>0&&<span className={s.count}>{count} {count===1?'item':'items'}</span>}
          {availability.kind!=='signedOut'&&availability.kind!=='origin'&&
            <button type="button" className={s.iconButton} disabled={busy} onClick={refreshQuietly} aria-label="Refresh cart" title="Refresh cart"><Icon name="refresh" size={16}/></button>}</div>
        {group.cancelled&&!groupMode&&<CancelledNote done={group.cancelled} onClose={group.clearCancelled}/>}
        {groupMode&&<GroupDetails link={group.link} group={group.group} note={group.note} failed={group.failed} hasItems={!!cart?.items.length} onRetry={group.retry}/>}
        {groupMode&&group.banner&&<AddedBanner change={group.banner} onClose={group.dismiss}/>}
        {/* R59: where the group is ordering from, and its menu in the chat (adds go into this shared cart, host rules apply). */}
        {shared&&group.group&&<div className={s.groupFrom}>
          <span><Icon name="utensils" size={15}/> Ordering from <strong>{group.group.restaurant}</strong></span>
          {ready?.model&&<button type="button" className={s.secondary} disabled={!canChat} onClick={()=>{closeReview();void send('browse group menu','Browse menu')}}>
            <Icon name="search" size={15}/>Browse menu</button>}</div>}
        {!cart?<div className={s.empty}>{availability.kind==='checking'&&<div className={s.skeleton} aria-hidden="true"><span/><span/></div>}<p>{view.cart||'Checking your cart…'}</p></div>:<>
          {groupMode&&<p className={s.sharedHead}>Shared cart ({count} {count===1?'item':'items'})</p>}
          {ready?.model&&ready.checkout&&!group.link&&<ModeSwitch mode={group.mode} busy={busy} onChoose={group.choose}/>}
          {!cart.items.length && <div className={s.empty}><span className={s.emptyArt} aria-hidden="true"><Icon name="basket" size={34}/><Icon name="sparkles" size={13}/></span><p>Your cart is empty.</p><small>Ask Genie for a dish, then tap Add.</small></div>}
          {cart.items.map(item=><div className={s.line} key={item.dish_id} data-fresh={shared&&group.fresh.has(item.dish_id)||undefined}>
            <span className={s.item}>{item.name}<small className="num">{money(item.unit_price)} each{itemsBlocked&&cart.restrictions.blockedItems.includes(item.dish_id)&&<b className={s.flag}> · can’t be ordered</b>}</small>
              {shared&&group.group&&(line=>line&&line.added.length>0&&<small className={s.addedBy}>{line.added.map(a=><Who key={a.key} view={group.group!} person={a}/>)}{addedBy(line,group.group!)}</small>)(group.group.cart.items.find(l=>l.dish_id===item.dish_id))}</span>
            {/* R63: + and − change the cart directly (step, flush): no chat message. The quantity shows at once; the line's
                price follows it, and the total and budget are the server's once it confirms. */}
            {ready?.model?<span className={s.stepper}>
              <button type="button" disabled={stepLocked||qty(item)<1} aria-label={(qty(item)>1?'Decrease ':'Remove ')+item.name}
                onClick={()=>step(item.dish_id,item.quantity,-1)}><Icon name="minus" size={14}/></button>
              <output aria-label={'Quantity of '+item.name}>{qty(item)}</output>
              <button type="button" disabled={stepLocked||qty(item)>=50} aria-label={'Increase '+item.name}
                onClick={()=>step(item.dish_id,item.quantity,1)}><Icon name="plus" size={14}/></button>
            </span>:<span>× {item.quantity}</span>}
            <strong className="num">{money(qty(item)===item.quantity?item.line_total:item.unit_price*qty(item))}</strong></div>)}
          {cart.items.length>0&&<div className={s.total}><span>Total{cartPending&&<small className={s.updating}> · Updating…</small>}</span><b className="num">{money(cart.total)}</b></div>}
          <p role="status" className={s.sr}>{cartSay}</p>
          <BudgetBar total={cart.total} budget={cart.budget} disabled={busy} saved={budgetSaved===cart.budget?budgetSaved:null} onApply={ready?.model||availability.kind==='ready'?applyBudget:undefined}/>
          {ready?.model&&ready.checkout&&cart.items.length>0&&<button type="button" className={cart.blocked?s.ghost:s.primary} disabled={!canChat} onClick={openReview}><Icon name="receipt" size={16}/>{groupMode?'Review and place order (host only)':'Review order'}</button>}
          {shared&&<CancelGroup busy={busy} onConfirm={group.cancel}/>}
          <Status cart={cart} caps={{chat:!!ready?.model,checkout:!!ready?.model&&!!ready.checkout}}/>
          <Restrictions cart={cart}/>
        </>}
        {/* R41: order history as one switch with one line of explanation (was a folded block of two paragraphs). */}
        {ready?.model&&ready.checkout&&<div className={s.memory}>
          <div><strong><Icon name="history" size={15}/> Order history</strong>
            <small>{ready.useHistory?'Remembers up to 5 new orders for suggestions. Turning it off clears them.':'Off. Turn on to get suggestions from your past orders.'}</small></div>
          <button type="button" role="switch" aria-checked={!!ready.useHistory} aria-label="Order history" className={s.toggle} disabled={busy}
            onClick={()=>void send(ready.useHistory?'stop using order history':'use order history')}><span aria-hidden="true"/></button>
        </div>}
        {ready?.model&&<button type="button" className={s.ghost} disabled={busy} onClick={newChat}>Start new chat</button>}
        {cart&&<>
          {ready?.model&&<p className={s.note}>Depending on server configuration, chat messages may be sent to an external AI model provider; don’t include personal or health details.</p>}
          <details className={s.fold}>
            <summary>More about this panel</summary>
            <p>{ready?.model&&'Refreshing clears approvals. Chat understands English and some Hinglish. '}Save restrictions in your profile. Menu tags cannot verify kitchen cross-contact.</p>
            <p>{CHAT_NOTICE.scope}</p>
            {ready?.model&&ready.checkout&&<p>Likes, dislikes and spice level are remembered too. <button type="button" className={s.link} disabled={busy} onClick={()=>void send('reset tastes')}>Reset them</button></p>}
            <p>Orders are simulated: nothing is cooked, delivered or charged.</p>
          </details>
        </>}
      </aside>
    </div>
  </main>
}
