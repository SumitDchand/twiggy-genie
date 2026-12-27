'use client'

// R31 (G3): live status pushed by /api/track (Server-Sent Events). Display only; order actions still go through chat.
// R59: shared by the chat (an order just placed), the review page's confirmation and Orders > Active.
import {useEffect,useState} from 'react'
import type {TrackFrame} from '../../src/agent/tracking.ts'
import {Icon} from '../icons.tsx'
import s from './genie/genie.module.css'

export const STEPS=['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'] as const
export const stepLabel:Record<string,string>={PLACED:'Placed',ACCEPTED:'Accepted',PREPARING:'Preparing',OUT_FOR_DELIVERY:'On the way',DELIVERED:'Delivered',CANCELLED:'Cancelled'}
export const clock=(iso:string|null)=>iso&&Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):null

/** The status steps, from a live frame or a stored timeline. */
export function Steps({status,timeline,times}:{status:string|undefined,timeline:readonly {status:string,at:string,reached:boolean}[],times?:boolean}) {
  const reached=new Map(timeline.filter(t=>t.reached).map(t=>[t.status,t.at]))
  return <ol className={s.steps}>
    {STEPS.map(step=><li key={step} data-reached={reached.has(step)||undefined} aria-current={status===step?'step':undefined}>
      {stepLabel[step]}{times&&reached.has(step)&&<small className="num">{clock(reached.get(step)!)}</small>}</li>)}
  </ol>
}

/** R65: the live status of one order, pushed by /api/track (shared by OrderTracker and the Orders page's timeline). */
export function useTrack(id:string) {
  const [frame,setFrame]=useState<TrackFrame|null>(null)
  // Rendered only in the browser after an order exists, so the capability check runs client-side.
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
  return {frame,note}
}

export function OrderTracker({id,title='Your order'}:{id:string,title?:string}) {
  const {frame,note}=useTrack(id)
  const status=frame?.status
  const eta=clock(frame?.estimated_delivery_at??null)
  return <article className={s.tracker} aria-label={'Live tracking for '+title.toLowerCase()}>
    <div className={s.cardHead}><Icon name="package" size={18}/><h2>{title}</h2>
      <span className={s.badge} data-status={status??'PENDING'}>{status?stepLabel[status]??status:'Waiting'}</span></div>
    {status==='CANCELLED'?<p>This order was cancelled.</p>:<Steps status={status} timeline={frame?.timeline??[]}/>}
    <small aria-live="polite">{note}{eta&&status!=='DELIVERED'&&status!=='CANCELLED'?' · Estimated arrival '+eta:''} · Simulated order</small>
    {/* The order id is internal; it stays reachable (for "track <id>") but folded away. */}
    <details className={s.ref}><summary>Order reference</summary><code>{id}</code></details>
  </article>
}

const stepIcon:Record<string,'check'|'truck'>={OUT_FOR_DELIVERY:'truck'}
const clock24=(iso:string)=>new Date(iso).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',hour12:false})
/**
 * R65: the Orders page's timeline. Five steps in a row, each a circle on one line, with its time once reached: a tick,
 * or a truck for "On the way"; the last reached step is filled. An ordered list, so its order and the current step
 * (aria-current="step") reach assistive technology; the icons are decorative.
 */
export function Timeline({status,timeline,className}:{status:string|undefined,timeline:readonly {status:string,at:string,reached:boolean}[],className?:string}) {
  const reached=new Map(timeline.filter(t=>t.reached).map(t=>[t.status,t.at]))
  const last=STEPS.findLast(step=>reached.has(step))
  return <ol className={className} aria-label="Order status">
    {STEPS.map(step=>{
      const at=reached.get(step)
      return <li key={step} data-reached={at!==undefined||undefined} data-last={step===last||undefined} aria-current={status===step?'step':undefined}>
        <span aria-hidden="true">{at!==undefined&&<Icon name={stepIcon[step]??'check'} size={14}/>}</span>
        <b>{stepLabel[step]}</b>{at!==undefined?<small className="num">{clock24(at)}</small>:<small className={s.sr}>not yet</small>}</li>
    })}
  </ol>
}
