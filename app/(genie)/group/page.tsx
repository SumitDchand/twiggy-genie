'use client'

// R42 (bonus X3): the shared group-order page. Friends add dishes to the host's cart; the host places the order in
// Genie after the usual review and "yes". This page never places, confirms or cancels an order.
// R58: friends join with a name first; the live panel shows everyone who joined (one letter and a name each), the
// shared cart with who added each dish, the total against the host's budget, and what changed. It re-reads the
// group every 3 s while visible, so host and friends see each other's changes without a refresh.
import Link from 'next/link'
import {useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type FormEvent} from 'react'
import s from '../genie/genie.module.css'
import g from './group.module.css'
import {ThemeToggle} from '../../ThemeToggle.tsx'
import {MainNav} from '../MainNav.tsx'
import {Icon} from '../../icons.tsx'
import {closesIn, groupCall, groupToken, RETURN_KEY} from './link.ts'
import {readGroupStream, startStream} from './stream.ts'
import {activity, addedBy, GROUP_READ_TIMEOUT_MS, groupPageStep, pollOutcome, startPolling, staleText, type Change, type PollOutcome} from './live.ts'
import {Avatar, People, ProfileBadge, Who} from './People.tsx'
import {BudgetBar, saveBudget} from '../genie/BudgetBar.tsx'
import {AddedBanner, CancelGroup, NAME_KEY} from '../genie/GroupPanel.tsx'
import {GroupHub} from './GroupHub.tsx'
import type {GroupView} from '../../../src/domain/group.ts'

const money = (n:number) => '₹' + n.toLocaleString('en-IN')
const labels:Record<string, string> = {veg:'Vegetarian', nonveg:'Non-vegetarian', egg:'Contains egg'}
const spiceWord = (n:number) => n <= 0 ? 'Not spicy' : n <= 2 ? 'Mild' : n === 3 ? 'Medium' : 'Spicy'
const subscribe = (f:() => void) => { window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f) }
const JOINED_KEY = 'twiggy-group-joined'

type State = {kind:'loading'} | {kind:'retrying'} | {kind:'signedOut'} | {kind:'invalid', message:string} | {kind:'ready', view:GroupView}

export default function Group() {
  const token = useSyncExternalStore(subscribe, () => groupToken(window.location.hash), () => null)
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false)
  const [state, setState] = useState<State>({kind:'loading'})
  const [name, setName] = useState(() => typeof window === 'undefined' ? '' : localStorage.getItem(NAME_KEY) ?? '')
  const [note, setNote] = useState<{tone:'ok'|'warn', text:string}|null>(null)
  const [busy, setBusy] = useState(false)
  const [seenAt, setSeenAt] = useState(0)
  const [feed, setFeed] = useState<Change[]>([])
  const [banner, setBanner] = useState<Change|null>(null)
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set())
  // Joined in this tab: covers a database without the members table, where the server can't remember the join.
  const [joinedHere, setJoinedHere] = useState<string|null>(() => typeof window === 'undefined' ? null : sessionStorage.getItem(JOINED_KEY))
  const last = useRef<GroupView|null>(null)
  // R59: consecutive failed reads (shown as "Reconnecting…" over the last good view), and the order requests were
  // sent in, so an older answer that arrives late never replaces a newer one.
  const failures = useRef(0)
  const [lost, setLost] = useState(0)
  const sent = useRef(0), applied = useRef(0)

  function show(view:GroupView, n:number) {
    if (n < applied.current) return
    applied.current = n
    failures.current = 0; setLost(0)
    const changes = activity(last.current, view).filter(c => !c.you)
    last.current = view
    if (changes.length) {
      setFeed(old => [...old, ...changes].slice(-6))
      // R58: someone else's newest addition is announced at the top of the cart and its line is highlighted.
      const adds = changes.filter(c => c.kind === 'add')
      if (adds.length) { setBanner(adds.at(-1)!); setFresh(new Set(adds.map(c => c.dish!))); setTimeout(() => setFresh(new Set()), 8000) }
    }
    setState({kind:'ready', view}); setSeenAt(Date.now())
  }
  async function refresh(t:string):Promise<PollOutcome> {
    const n = ++sent.current
    const {status, data} = await groupCall<GroupView>({action:'view', token:t}, GROUP_READ_TIMEOUT_MS)
    const outcome = pollOutcome(status)
    const step = groupPageStep(!!last.current, outcome)
    if (step === 'show') { show(data, n); return outcome }
    if (n < applied.current) return outcome
    // R59: a failed read used to replace the whole page with "Group orders aren’t available right now" until the next
    // good one, so a busy moment made the page flip. Now only a definite answer does that.
    if (step === 'keep' || step === 'retrying') {
      failures.current++; setLost(failures.current)
      if (step === 'retrying') setState({kind:'retrying'})
      return outcome
    }
    applied.current = n
    if (step === 'signedOut') setState({kind:'signedOut'})
    else setState({kind:'invalid', message:data.message ?? 'This group link isn’t available.'})
    return outcome
  }
  const poll = useEffectEvent((t:string) => refresh(t))
  const streamed = useEffectEvent((v:GroupView) => show(v, ++sent.current))
  useEffect(() => {
    if (!token) return
    const visible = () => document.visibilityState === 'visible'
    // R60: changes are pushed (stream.ts): a friend's add shows here in about a second. Nothing runs while the tab is hidden.
    const stream = startStream((beat, signal) => readGroupStream<GroupView>(token, streamed, beat, signal), visible, () => void polling.now())
    // R58/R59 polling stays as the watchdog: one read at a time, backing off after failures (3, 6, 12, then 20 s),
    // and only while the stream is silent or unavailable. Coming back to the tab reads at once.
    const polling = startPolling(() => poll(token), () => visible() && !stream.live())
    const shown = () => { if (visible()) void polling.now(); else stream.pause() }
    document.addEventListener('visibilitychange', shown)
    return () => { stream.stop(); polling.stop(); document.removeEventListener('visibilitychange', shown) }
  }, [token])

  async function act(body:Record<string, unknown>, done:string) {
    if (!token) return false
    setBusy(true); setNote(null)
    const n = ++sent.current
    const {status, data} = await groupCall<GroupView>({...body, token})
    setBusy(false)
    if (status === 200) { show(data, n); setNote({tone:'ok', text:done}); return true }
    if (status === 401) setState({kind:'signedOut'})
    // R59: no answer doesn't mean nothing happened: the change may have been saved. Never suggest simply repeating it.
    else if (pollOutcome(status) === 'transient') setNote({tone:'warn', text:'Couldn’t confirm that change. The shared cart updates on its own: check it before trying again.'})
    else setNote({tone:'warn', text:data.message ?? 'That didn’t work. Try again.'})
    return false
  }
  async function join(e:FormEvent) {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) { setNote({tone:'warn', text:'Enter your name first, so everyone knows who added what.'}); return }
    localStorage.setItem(NAME_KEY, clean)
    if (await act({action:'join', name:clean}, 'You joined. Add your dishes from the menu.') && token) {
      sessionStorage.setItem(JOINED_KEY, token); setJoinedHere(token)
    }
  }
  function add(id:string, dish:string) {
    const clean = name.trim()
    if (!clean) { setNote({tone:'warn', text:'Enter your name first, so the host knows who added what.'}); return }
    void act({action:'add', dish_id:id, name:clean}, 'Added ' + dish + ' to the group order.')
  }
  async function cancelGroup():Promise<string|null> {
    if (!token) return null
    const {status, data} = await groupCall<{cancelled?:true}>({action:'cancel', token})
    if (status === 200 || status === 410) { await refresh(token); return null }
    return data.message ?? 'Couldn’t cancel the group order. Try again.'
  }
  function login() { if (token) sessionStorage.setItem(RETURN_KEY, '/group#' + token) }

  const view = state.kind === 'ready' ? state.view : null
  const until = view ? new Date(view.expiresAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : ''
  const inside = !!view && (view.isHost || view.joined || (!!token && joinedHere === token))
  const host = view && view.hostName !== 'Host' ? view.hostName : 'the host'
  const portions = view?.cart.items.reduce((n, i) => n + i.quantity, 0) ?? 0
  return <main className={s.page}>
    <header><Link href="/" className={s.brand}><span className={s.mark} aria-hidden="true"><Icon name="sparkles" size={16}/></span> <b className={s.name}>Twiggy Genie</b></Link>
      <div className={s.end}><MainNav/><ProfileBadge/><ThemeToggle/></div></header>
    <div className={g.wrap}>
      {!hydrated || (token && state.kind === 'loading') ? <section className={g.panel} aria-busy="true"><p className={g.muted}>Opening the group order…</p></section>
      : !token ? <GroupHub/>
      : state.kind === 'signedOut' ? <section className={g.panel}><p className={s.label}><Icon name="users" size={13}/> Group order</p>
          <h1>You’re invited to a group order</h1>
          <p>Log in or sign up to see the menu and add your dishes. Your saved diet and allergies are checked for every dish you add.</p>
          <Link href="/account" className={s.cta} onClick={login}>Log in or sign up</Link></section>
      : state.kind === 'retrying' ? <section className={g.panel} aria-busy="true"><h1>Group order</h1>
          <p role="status">Couldn’t open the group order yet. Retrying on its own: you don’t need to reload.</p></section>
      : state.kind === 'invalid' ? <section className={g.panel}><h1>Group order</h1><p role="alert">{state.message}</p><Link href="/genie" className={s.cta}>Open Genie</Link></section>
      : view && !inside && view.open ? <section className={g.panel + ' ' + g.join} aria-labelledby="join-title">
          <span className={g.joinArt} aria-hidden="true"><Icon name="users" size={26}/></span>
          <h1 id="join-title">Join group order</h1>
          <p className={g.muted}>You’ve been invited to a group order by {host}.</p>
          <dl className={g.facts}>
            <dt><Icon name="utensils" size={15}/> Restaurant</dt><dd>{view.restaurant}</dd>
            <dt><Icon name="wallet" size={15}/> Budget</dt><dd className="num">{money(view.cart.budget)} <small>(the host’s)</small></dd>
            <dt><Icon name="clock" size={15}/> Open until</dt><dd>{until}</dd>
            <dt><Icon name="users" size={15}/> Joined</dt><dd>{view.participants.map(p => p.name).join(', ')}</dd>
          </dl>
          <p className={g.small}>Your own saved diet and allergies are checked for every dish you add. Only the host can review and place the order.</p>
          <form className={g.joinForm} onSubmit={e => void join(e)}>
            <label htmlFor="group-name">Enter your name to join</label>
            <span className={g.nameField}><Icon name="user" size={16}/><input id="group-name" value={name} maxLength={30} autoComplete="given-name"
              onChange={e => setName(e.target.value)} placeholder="For example, Aman" disabled={busy}/></span>
            <button type="submit" className={s.primary} disabled={busy}><Icon name="users" size={16}/>Join group order</button>
          </form>
          {note && <p role={note.tone === 'warn' ? 'alert' : 'status'} className={note.tone === 'warn' ? s.warning : g.ok}>{note.text}</p>}
        </section>
      : view && <>
        <section className={g.panel} aria-labelledby="group-title">
          <p className={s.label}><Icon name="users" size={13}/> Group order{view.isHost ? ' · you’re the host' : ''}</p>
          <h1 id="group-title">{view.restaurant}</h1>
          <p className={g.muted}>{view.open ? (seenAt ? closesIn(view.expiresAt, seenAt) + ' (open until ' + until + ')' : 'Open until ' + until)
            : 'This group order is closed: the host placed the order, closed the link, or it timed out.'}</p>
          <p role="status" className={g.stale} hidden={!lost}>{lost ? staleText(seenAt, lost) : ''}</p>
          <p>Dishes go into {view.isHost ? 'your' : 'the host’s'} cart. Only the host can place the order, in Genie, after reviewing it and saying yes. Orders are simulated: nothing is cooked, delivered or charged.</p>
          {view.isHost && <div className={g.hostActions}><Link href="/genie?view=review" className={s.cta}>Review and place order (host only)</Link>
            {view.open && <CancelGroup busy={busy} onConfirm={cancelGroup}/>}</div>}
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
          <div className={s.groupLiveHead}><h2><Icon name="users" size={18}/> Group order</h2>
            <span className={s.groupActive} data-closed={!view.open || undefined}><Icon name="clock" size={13}/> {view.open ? 'Active · open until ' + until : 'Closed'}</span></div>
          <People view={view}/>
          {banner && <AddedBanner change={banner} onClose={() => setBanner(null)}/>}
          <div className={s.cartHead}><h2><Icon name="cart" size={18}/> Shared cart</h2>{portions > 0 && <span className={s.count}>{portions} {portions === 1 ? 'item' : 'items'}</span>}</div>
          {!view.cart.items.length && <div className={s.empty}><Icon name="cart" size={22}/><p>Nothing added yet.</p></div>}
          {view.cart.items.map(i => <div className={s.line} key={i.dish_id} data-fresh={fresh.has(i.dish_id) || undefined}>
            <span className={s.item}>{i.quantity} × {i.name}
              {i.added.length > 0 && <small className={s.addedBy}>{i.added.map(a => <Who key={a.key} view={view} person={a}/>)}{addedBy(i, view)}</small>}</span>
            {i.mine > 0 && view.open && <button type="button" className={s.iconButton} disabled={busy} aria-label={'Remove one ' + i.name + ' you added'} title="Remove one you added"
              onClick={() => void act({action:'remove', dish_id:i.dish_id}, 'Removed one ' + i.name + '.')}><Icon name="minus" size={15}/></button>}
            <strong className="num">{money(i.line_total)}</strong></div>)}
          {view.cart.items.length > 0 && <div className={s.total}><span>Total</span><b className="num">{money(view.cart.total)}</b></div>}
          <BudgetBar total={view.cart.total} budget={view.cart.budget} guest={!view.isHost} disabled={busy}
            onApply={view.isHost ? async amount => { const problem = await saveBudget(amount); if (!problem && token) await refresh(token); return problem } : undefined}/>
          {feed.length > 0 && <section className={s.groupFeed} aria-label="Group activity"><h3>Activity</h3>
            <ul aria-live="polite">{feed.map((c, k) => <li key={k}>{c.who && <Avatar letter={c.who.letter} tone={c.who.tone} small/>}{c.text}</li>)}</ul></section>}
          {view.isHost ? <Link href="/genie?view=review" className={s.cta}>Review and place order (host only)</Link>
            : <p className={s.meta}><Icon name="receipt" size={14}/> Only the host can review and place the order.</p>}
          <p className={s.note}>The host’s delivery address, budget and allergy rules apply to the whole order. Prices and availability are checked again when the host reviews it.</p>
        </aside>
      </>}
    </div>
  </main>
}
