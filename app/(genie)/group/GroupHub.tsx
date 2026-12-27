'use client'

// R59: /group without an invite link (the Group tab). A host whose link lives in this tab goes straight to it; a host
// whose link was made in another tab sees their open group (restaurant and closing time only: the link itself can't
// be rebuilt, the server keeps only its digest); everyone else gets a short "Start a group order" guide.
import Link from 'next/link'
import {useEffect, useState} from 'react'
import s from '../genie/genie.module.css'
import g from './group.module.css'
import {Icon} from '../../icons.tsx'
import {clock, GROUP_LINK_KEY, groupCall, liveLink} from './link.ts'
import {GROUP_READ_TIMEOUT_MS} from './live.ts'

type Hub = {kind:'checking'} | {kind:'signedOut'} | {kind:'none'} | {kind:'problem'} | {kind:'hosting', restaurant:string, until:string}

export function GroupHub() {
  const [hub, setHub] = useState<Hub>({kind:'checking'})
  useEffect(() => {
    const mine = liveLink(sessionStorage.getItem(GROUP_LINK_KEY), Date.now())
    if (mine) { window.location.replace('/group#' + mine.token); return }
    let live = true
    void groupCall<{hosting?:boolean, restaurant?:string, expiresAt?:string}>({action:'mine'}, GROUP_READ_TIMEOUT_MS).then(({status, data}) => {
      if (!live) return
      if (status === 401) setHub({kind:'signedOut'})
      else if (status === 200 && data.hosting && data.restaurant && data.expiresAt) setHub({kind:'hosting', restaurant:data.restaurant, until:clock(data.expiresAt)})
      else if (status === 200) setHub({kind:'none'})
      else setHub({kind:'problem'})
    })
    return () => { live = false }
  }, [])

  if (hub.kind === 'checking') return <section className={g.panel} aria-busy="true"><p className={g.muted}>Checking for your group order…</p></section>
  if (hub.kind === 'problem') return <section className={g.panel}><h1>Group order</h1><p role="alert">Group orders aren’t available right now.</p>
    <Link href="/genie" className={s.cta}>Open Genie</Link></section>
  if (hub.kind === 'hosting') return <section className={g.panel + ' ' + g.hub} aria-labelledby="hub-title">
    <p className={s.label}><Icon name="users" size={13}/> Group order · you’re the host</p>
    <h1 id="hub-title">Your group order</h1>
    <p>You’re hosting a group order from <strong>{hub.restaurant}</strong>, open until {hub.until}.</p>
    <p className={g.small}>The invite link stays in the tab where you created it: share it from there. Only you, the host, can review and place the order.</p>
    <div className={g.hostActions}><Link href="/genie?view=review" className={s.cta}>Review and place order (host only)</Link>
      <Link href="/genie" className={g.secondaryLink}>Open Genie</Link></div>
  </section>
  return <section className={g.panel + ' ' + g.hub} aria-labelledby="hub-title">
    <p className={s.label}><Icon name="users" size={13}/> Group order</p>
    <h1 id="hub-title">Start a group order</h1>
    <p>Order together from one restaurant: friends add their own dishes to your cart, and you review and place one order.</p>
    <ol className={g.steps}>
      <li><Icon name="utensils" size={16}/><span>In Genie, add one dish from the restaurant you want.</span></li>
      <li><Icon name="link" size={16}/><span>Tap <strong>Group order</strong> in the cart and share the invite link that appears.</span></li>
      <li><Icon name="users" size={16}/><span>Friends sign in, join with their name and add dishes. Each person’s dishes are checked against their own saved diet and
        allergies; your delivery address, budget and allergy rules apply to the whole order.</span></li>
      <li><Icon name="clipboardCheck" size={16}/><span>You review the order and place it. Orders are simulated: nothing is cooked, delivered or charged.</span></li>
    </ol>
    {hub.kind === 'signedOut' ? <Link href="/account" className={s.cta}>Log in or sign up</Link> : <Link href="/genie" className={s.cta}>Start in Genie</Link>}
    <p className={g.small}>Got an invite? Open the link your host shared: it brings you straight to their group.</p>
  </section>
}
