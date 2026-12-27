'use client'

// R58: the host's group order inside Genie's cart panel (owner's six-stage design).
//  1. "Personal order | Group order" switch under the cart heading.
//  2. Group order turns "Your cart" into "Group cart" at once, with the invite link and a separate participant list.
//     The link is made as soon as the cart has a dish (the group orders from that restaurant).
//  3. Friends' additions show as a notification at the top of the cart and a highlighted line, with their icon.
//  4. The cart's budget bar keeps its inline "Increase budget" (BudgetBar.tsx).
//  5. "Cancel group order" (host only) asks first, in a dialog that says what will happen.
//  6. After cancelling: back to "Your cart", with a confirmation. The link no longer works anywhere.
// The hook re-reads the group every 3 s while the tab is visible; when the cart's version moves, the page refreshes
// its own cart (no "Update cart" button), and each change becomes a short activity line.
import {useEffect, useEffectEvent, useRef, useState, useSyncExternalStore} from 'react'
import s from './genie.module.css'
import {Icon} from '../../icons.tsx'
import {Avatar, People} from '../group/People.tsx'
import {readGroupStream, startStream} from '../group/stream.ts'
import {activity, GROUP_READ_TIMEOUT_MS, groupName, leftText, pollOutcome, startPolling, type Change, type PollOutcome} from '../group/live.ts'
import {clock, groupCall, GROUP_LINK_KEY, readLink, type StoredLink} from '../group/link.ts'
import type {GroupView} from '../../../src/domain/group.ts'

export const NAME_KEY = 'twiggy-group-name'
const MODE_KEY = 'twiggy-cart-mode'
const noop = () => () => {}
const FRESH_MS = 8000

type Mode = 'personal'|'group'
type Hook = {enabled:boolean, cartVersion:number|undefined, cartItems:number, name:string,
  onStale:() => void, onActivity:(changes:Change[]) => void}
export type Cancelled = {removed:number, kept:number}

const stored = <T,>(key:string, read:(v:string|null) => T, fallback:T) => typeof window === 'undefined' ? fallback : read(sessionStorage.getItem(key))

export function useHostGroup({enabled, cartVersion, cartItems, name, onStale, onActivity}:Hook) {
  const [link, setLink] = useState<StoredLink|null>(() => stored(GROUP_LINK_KEY, readLink, null))
  const [mode, setMode] = useState<Mode>(() => stored<Mode>(MODE_KEY, v => v === 'group' ? 'group' : 'personal', 'personal'))
  const [group, setGroup] = useState<GroupView|null>(null)
  const [note, setNote] = useState('')
  const [failed, setFailed] = useState(false)
  const [banner, setBanner] = useState<Change|null>(null)
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set())
  const [cancelled, setCancelled] = useState<Cancelled|null>(null)
  const last = useRef<GroupView|null>(null)
  const creating = useRef(false)
  const stale = useEffectEvent(onStale)
  const said = useEffectEvent(onActivity)
  const version = useEffectEvent(() => cartVersion)
  const token = link?.token
  const groupMode = mode === 'group' || !!link

  function end(message:string) {
    sessionStorage.removeItem(GROUP_LINK_KEY); sessionStorage.setItem(MODE_KEY, 'personal')
    setLink(null); setGroup(null); setMode('personal'); setBanner(null); setFresh(new Set()); last.current = null
    if (message) setNote(message)
  }
  const ended = useEffectEvent(end)
  useEffect(() => {
    if (!token || !enabled) return
    let stop = false
    // R59: one read at a time, and longer waits after failed reads (startPolling): overlapping polls on a slow
    // connection or a busy server only queue more work behind the same rows. A failed read changes nothing here.
    const apply = (data:GroupView) => {
      if (stop || !data.open) return
      const changes = activity(last.current, data)
      last.current = data
      setGroup(data)
      if (changes.length) said(changes)
      // R58 (stage 3): a friend's newest addition is announced at the top of the cart and its line is highlighted.
      const theirs = changes.filter(c => c.kind === 'add' && !c.you)
      if (theirs.length) {
        setBanner(theirs.at(-1)!)
        setFresh(new Set(theirs.map(c => c.dish!)))
        setTimeout(() => { if (!stop) setFresh(new Set()) }, FRESH_MS)
      }
      // Friends (or another tab) changed the cart: refresh this page's cart, no "Update cart" needed.
      const mine = version()
      if (mine !== undefined && data.cart.version !== mine) stale()
    }
    const tick = async ():Promise<PollOutcome> => {
      const {status, data} = await groupCall<GroupView>({action:'view', token}, GROUP_READ_TIMEOUT_MS)
      const outcome = pollOutcome(status)
      if (stop) return outcome
      if (status === 200) { apply(data); return outcome }
      if (status === 404 || status === 410) ended(data.message ?? 'Your group order has ended.')
      return outcome
    }
    const visible = () => !document.hidden
    // R60: friends' changes are pushed (group/stream.ts) and appear here in about a second, with nothing to click.
    const stream = startStream((beat, signal) => readGroupStream<GroupView>(token, apply, beat, signal), visible, () => void polling.now())
    // The R59 poll is the watchdog: it reads only while the stream is silent or unavailable.
    const polling = startPolling(tick, () => visible() && !stream.live())
    // R59: back in the foreground, the cart is re-read at once, alongside the group view, rather than after it: friends'
    // adds made while this tab was hidden appear without waiting a full view round trip (read-only; it never runs a turn).
    const shown = () => { if (!document.hidden) { void polling.now(); stale() } else stream.pause() }
    document.addEventListener('visibilitychange', shown)
    return () => { stop = true; stream.stop(); polling.stop(); document.removeEventListener('visibilitychange', shown) }
  }, [token, enabled])

  async function create(keep:'cart'|'none') {
    if (creating.current) return
    creating.current = true
    setNote('Creating the invite link…'); setFailed(false)
    const clean = groupName(name)
    const {status, data} = await groupCall<{token:string, expiresAt:string, restaurant:string}>({action:'create', minutes:60, keep, ...(clean ? {name:clean} : {})})
    creating.current = false
    if (status !== 200) { setNote(data.message ?? 'Couldn’t create the invite link.'); setFailed(true); return }
    const next = {url:window.location.origin + '/group#' + data.token, token:data.token, expiresAt:data.expiresAt}
    sessionStorage.setItem(GROUP_LINK_KEY, JSON.stringify(next)); sessionStorage.removeItem('twiggy-group-empty')
    setLink(next); setGroup(null); last.current = null; setNote('')
  }
  const make = useEffectEvent(create)
  // R58 (stage 2): in group mode the link is made as soon as the cart has a dish. A group started from an empty cart
  // treats its first dish as part of the group; one started from a full cart keeps what was there as the host's own.
  useEffect(() => {
    if (!enabled || mode !== 'group' || link || failed || !cartItems) return
    const id = setTimeout(() => void make(sessionStorage.getItem('twiggy-group-empty') === '1' ? 'none' : 'cart'), 0)
    return () => clearTimeout(id)
  }, [enabled, mode, link, failed, cartItems])

  function choose(next:Mode) {
    if (link) return // ending a live group is "Cancel group order", which asks first
    sessionStorage.setItem(MODE_KEY, next); setMode(next); setCancelled(null); setFailed(false); setNote('')
    if (next === 'group') sessionStorage.setItem('twiggy-group-empty', cartItems ? '0' : '1')
  }
  async function cancel():Promise<string|null> {
    if (!token) return null
    const {status, data} = await groupCall<{cancelled?:true, removed?:number, kept?:number}>({action:'cancel', token})
    if (status === 200 && data.cancelled) {
      end(''); setCancelled({removed:data.removed ?? 0, kept:data.kept ?? 0}); onStale()
      return null
    }
    if (status === 410 || status === 404) { end(data.message ?? 'Your group order has already ended.'); onStale(); return null }
    return data.message ?? 'Couldn’t cancel the group order. Try again.'
  }
  return {mode:groupMode ? 'group' as const : 'personal' as const, choose, link, group, note, failed, retry:() => setFailed(false),
    banner, dismiss:() => setBanner(null), fresh, cancel, cancelled, clearCancelled:() => setCancelled(null)}
}

export function ActiveBadge({expiresAt}:{expiresAt:string}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(id) }, [])
  return <span className={s.groupActive}><Icon name="clock" size={13}/> {leftText(expiresAt, now)}</span>
}

/** Stage 1: choose a personal or a group order. Hidden while a group is live (ending it is "Cancel group order"). */
export function ModeSwitch({mode, busy, onChoose}:{mode:Mode, busy:boolean, onChoose:(m:Mode) => void}) {
  return <div className={s.modeSwitch} role="radiogroup" aria-label="Order type">
    {(['personal', 'group'] as const).map(m => <button key={m} type="button" role="radio" aria-checked={mode === m} disabled={busy}
      onClick={() => onChoose(m)}><Icon name={m === 'group' ? 'users' : 'user'} size={16}/>{m === 'group' ? 'Group order' : 'Personal order'}</button>)}
  </div>
}

/** Stage 2: the invite link and the participants, as a separate section under the cart heading. */
export function GroupDetails({link, group, note, failed, hasItems, onRetry}:{link:StoredLink|null, group:GroupView|null, note:string, failed:boolean, hasItems:boolean, onRetry:() => void}) {
  const [copied, setCopied] = useState(false)
  const canShare = useSyncExternalStore(noop, () => typeof navigator.share === 'function', () => false)
  async function share(url:string) {
    try { await navigator.share({title:'Twiggy group order', text:'Add your dishes to my Twiggy order:', url}) } catch { /* dismissed */ }
  }
  return <section className={s.groupLive} aria-label="Group order details">
    {group && <div className={s.groupLiveHead}><strong>Group order</strong><ActiveBadge expiresAt={group.expiresAt}/></div>}
    {link ? <div className={s.inviteBox}><Icon name="link" size={18}/>
      <div><label htmlFor="group-link">Invite friends to this group order</label>
        <div className={s.inviteLink}>
          <input id="group-link" readOnly value={link.url} onFocus={e => e.currentTarget.select()}/>
          {canShare && <button type="button" className={s.iconButton} aria-label="Share group link" title="Share link" onClick={() => void share(link.url)}><Icon name="share" size={16}/></button>}
          <button type="button" className={s.iconButton} aria-label="Copy group link" title="Copy link"
            onClick={() => void navigator.clipboard?.writeText(link.url).then(() => setCopied(true))}><Icon name={copied ? 'check' : 'copy'} size={16}/></button>
        </div>
        {link.expiresAt && <small className={s.meta}>Valid until {clock(link.expiresAt)}. Friends sign in, join with their name and add dishes.</small>}</div></div>
    : <p className={s.meta}>{hasItems ? note || 'Creating the invite link…' : 'Add one dish to start: the group orders from that restaurant, and the invite link appears here.'}
      {failed && <button type="button" className={s.link} onClick={onRetry}>Try again</button>}</p>}
    {link && note && <p className={s.meta} role="status">{note}</p>}
    {group && <People view={group}/>}
  </section>
}

/** Stage 3: a friend's newest addition, at the top of the cart. */
export function AddedBanner({change, onClose}:{change:Change, onClose:() => void}) {
  return <div className={s.addedBanner} role="status">
    <Icon name="sparkles" size={15}/>{change.who && <Avatar letter={change.who.letter} tone={change.who.tone} small/>}
    <span>{change.text.replace(/\.$/, '')} to the group cart.</span>
    <button type="button" className={s.iconButton} aria-label="Dismiss" title="Dismiss" onClick={onClose}><Icon name="x" size={14}/></button>
  </div>
}

/** Stage 5: "Cancel group order", confirmed in a dialog. Keep group order (or Escape) changes nothing. */
export function CancelGroup({busy, onConfirm}:{busy:boolean, onConfirm:() => Promise<string|null>}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  async function confirm() {
    setWorking(true); setError('')
    const problem = await onConfirm()
    setWorking(false)
    if (problem) setError(problem); else dialog.current?.close()
  }
  return <>
    <button type="button" className={s.danger} disabled={busy} onClick={() => { setError(''); dialog.current?.showModal(); keep.current?.focus() }}><Icon name="circleX" size={16}/>Cancel group order</button>
    <dialog ref={dialog} className={s.cancelDialog} aria-labelledby="cancel-group-title" aria-describedby="cancel-group-effects">
      <button type="button" className={s.iconButton + ' ' + s.dialogClose} aria-label="Close" onClick={() => dialog.current?.close()}><Icon name="x" size={16}/></button>
      <span className={s.dangerArt} aria-hidden="true"><Icon name="circleX" size={22}/></span>
      <h2 id="cancel-group-title">Are you sure you want to cancel the group order?</h2>
      <div id="cancel-group-effects"><p>This will:</p>
        <ul><li>Remove the dishes added during this group order, by you and your friends</li>
          <li>End the collaboration for all participants</li>
          <li>Disable the invite link everywhere it was shared (it will no longer work)</li></ul>
        <p className={s.meta}>Dishes that were in your cart before the group order started stay. Nothing is ordered or charged.</p></div>
      {error && <p className={s.warning} role="alert">{error}</p>}
      <div className={s.dialogActions}>
        {/* showModal() focuses the first control (the ×); the safe choice gets focus instead. */}
        <button type="button" ref={keep} className={s.secondary} disabled={working} onClick={() => dialog.current?.close()}>Keep group order</button>
        <button type="button" className={s.dangerSolid} disabled={working} onClick={() => void confirm()}>{working ? 'Cancelling…' : 'Cancel group order'}</button>
      </div>
    </dialog>
  </>
}

/** Stage 6: back to "Your cart", saying what happened. */
export function CancelledNote({done, onClose}:{done:Cancelled, onClose:() => void}) {
  return <div className={s.cancelledNote} role="status">
    <Icon name="check" size={18}/>
    <div><strong>Group order cancelled</strong>
      <small>The invite link no longer works{done.removed ? ' and ' + done.removed + (done.removed === 1 ? ' portion' : ' portions') + ' added during the group order were removed' : ''}.
        {done.kept ? ' Dishes from before the group order stayed.' : ''}</small></div>
    <button type="button" className={s.iconButton} aria-label="Dismiss" title="Dismiss" onClick={onClose}><Icon name="x" size={14}/></button>
  </div>
}
