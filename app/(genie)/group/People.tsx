'use client'

// R58: profile icons. One letter and a colour tone per person (src/domain/identity.ts): the same icon in the header,
// the participant list and on every dish the person added. Hover or keyboard focus shows who it is (name, Host, how
// many portions), never login, delivery, diet or budget details.
import Link from 'next/link'
import {useEffect, useState} from 'react'
import s from '../genie/genie.module.css'
import {Icon} from '../../icons.tsx'
import {contributor} from './live.ts'
import type {GroupView} from '../../../src/domain/group.ts'

export function Avatar({letter, tone, small}:{letter:string, tone:number, small?:boolean}) {
  return <span className={small ? s.avatar + ' ' + s.avatarSmall : s.avatar} data-tone={tone} aria-hidden="true">{letter}</span>
}

/** A contributor's icon on a cart line: focusable, with a small card on hover and focus. */
export function Who({view, person}:{view:GroupView, person:{key:string, letter:string, tone:number}}) {
  const text = contributor(view, person.key)
  return <span className={s.who} tabIndex={0} aria-label={text || 'Added by someone who left'}>
    <Avatar letter={person.letter} tone={person.tone} small/>
    {text && <span className={s.whoCard} role="tooltip"><Avatar letter={person.letter} tone={person.tone}/><span>{text}</span></span>}
  </span>
}

export function People({view}:{view:GroupView}) {
  return <div className={s.people}>
    <p className={s.peopleHead}><Icon name="users" size={14}/> Participants ({view.participants.length})</p>
    <ul aria-label="People in this group order">{view.participants.map(p => <li key={p.key}>
      <span className={s.who} tabIndex={0} aria-label={contributor(view, p.key)}><Avatar letter={p.letter} tone={p.tone}/>
        <span className={s.whoCard} role="tooltip"><Avatar letter={p.letter} tone={p.tone}/><span>{contributor(view, p.key)}</span></span></span>
      <span>{p.name}{p.you ? ' (you)' : ''}{p.host && <small className={s.hostBadge}>Host</small>}</span></li>)}</ul>
  </div>
}

export type Me = {letter:string, tone:number, name:string}
let mine:Promise<Me|null>|null = null
/** The signed-in person's own icon, read once per page load from GET /api/auth (null when signed out). */
export function readMe():Promise<Me|null> {
  mine ??= fetch('/api/auth', {cache:'no-store', redirect:'error'}).then(async r => {
    if (!r.ok) return null
    const icon = (await r.json() as {icon?:Me}).icon
    return icon && typeof icon.letter === 'string' && Number.isInteger(icon.tone) && typeof icon.name === 'string' ? icon : null
  }).catch(() => null)
  return mine
}
export function useMe() {
  const [me, setMe] = useState<Me|null>(null)
  useEffect(() => { let live = true; void readMe().then(m => { if (live) setMe(m) }); return () => { live = false } }, [])
  return me
}

/** Gmail-style: the signed-in person's icon by "Delivery profile", linking to it. */
export function ProfileBadge() {
  const me = useMe()
  if (!me) return null
  return <Link href="/account" className={s.profileBadge} aria-label={'Your profile, signed in as ' + me.name} title={'Signed in as ' + me.name}>
    <Avatar letter={me.letter} tone={me.tone}/></Link>
}
