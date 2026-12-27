'use client'

// R59: one <nav aria-label="Main"> for the whole app. On wide screens it sits in the page header as a row of pills;
// on phones (≤ 40rem) the same element is a fixed bottom tab bar (one landmark either way, so assistive technology
// never meets two main navigations). The current tab has aria-current="page" and the filled green pill.
// usePathname: a Client Component re-renders on navigation, so the active tab is never stale (Next.js docs,
// "layouts-and-pages": layouts don't receive the pathname; read it in a Client Component).
import Link from 'next/link'
import {usePathname} from 'next/navigation'
import {Icon} from '../icons.tsx'
import {activeTab, TABS} from './nav.ts'
import n from './nav.module.css'

export function MainNav() {
  const current = activeTab(usePathname())
  return <nav aria-label="Main" className={n.nav}>
    <ul>{TABS.map(t => <li key={t.key}>
      <Link href={t.href} aria-current={current === t.key ? 'page' : undefined} className={n.tab}>
        <Icon name={t.icon} size={18}/><span>{t.label}</span></Link></li>)}</ul>
  </nav>
}
