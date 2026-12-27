// R59: the persistent app navigation (owner's design board): Genie | Orders | Group | Profile, on every signed-in page.
// Pure, so the mapping from a route to its tab is testable without a browser.
import type {IconName} from '../icons.tsx'

export type Tab = {key:'genie'|'orders'|'group'|'profile', label:string, href:string, icon:IconName}
export const TABS:readonly Tab[] = [
  {key:'genie', label:'Genie', href:'/genie', icon:'messageCircle'},
  {key:'orders', label:'Orders', href:'/orders', icon:'clipboardList'},
  {key:'group', label:'Group', href:'/group', icon:'users'},
  // The profile page keeps its /account address (links, sign-in returns and tests use it); the tab says Profile.
  {key:'profile', label:'Profile', href:'/account', icon:'user'},
]

/** Which tab a pathname belongs to ("/genie" and its review view → Genie; "/group" with or without a link → Group). */
export function activeTab(pathname:string|null):Tab['key']|null {
  const path = (pathname ?? '').split(/[?#]/)[0].replace(/\/+$/, '') || '/'
  for (const t of TABS) if (path === t.href || path.startsWith(t.href + '/')) return t.key
  return null
}
