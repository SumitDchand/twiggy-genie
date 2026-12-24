'use client'
/**
 * R38: a three-way theme control (System, Light, Dark) shown in every page header.
 *
 * - The choice lives in localStorage (see app/theme.ts). useSyncExternalStore reads it, with "system" as the
 *   server snapshot, so hydration never mismatches and other tabs follow a change (the storage event).
 * - With "System", a device switch between light and dark is applied at once (matchMedia change).
 * - useLayoutEffect re-applies the attribute before paint: in development, React's Strict Mode remount clears
 *   attributes set on <html> by the inline script (Next.js guide). In production it is a no-op.
 * - Accessibility: a labelled group of three toggle buttons with aria-pressed; each has a visible icon and an
 *   accessible name. Buttons are 2rem (32 px) square, above WCAG 2.2's 24 px minimum target.
 */
import {useLayoutEffect, useSyncExternalStore} from 'react'
import {readChoice, resolveTheme, THEME_EVENT, THEME_KEY, type ThemeChoice} from './theme.ts'
import s from './theme.module.css'

const DARK = '(prefers-color-scheme: dark)'

function stored(): ThemeChoice {
  try { return readChoice(localStorage.getItem(THEME_KEY)) } catch { return 'system' }
}
function apply(choice: ThemeChoice) {
  const systemDark = typeof matchMedia === 'function' && matchMedia(DARK).matches
  document.documentElement.setAttribute('data-theme', resolveTheme(choice, systemDark))
}
function subscribe(changed: () => void) {
  const media = typeof matchMedia === 'function' ? matchMedia(DARK) : null
  const onSystem = () => { if (stored() === 'system') apply('system'); changed() }
  window.addEventListener('storage', changed)
  window.addEventListener(THEME_EVENT, changed)
  media?.addEventListener('change', onSystem)
  return () => {
    window.removeEventListener('storage', changed)
    window.removeEventListener(THEME_EVENT, changed)
    media?.removeEventListener('change', onSystem)
  }
}

const OPTIONS: {value: ThemeChoice, label: string, icon: React.ReactNode}[] = [
  {value: 'system', label: 'Use device setting', icon: <path d="M3 5.5h14v9H3zM7.5 17.5h5M10 14.5v3" />},
  {value: 'light', label: 'Light theme', icon: <><circle cx="10" cy="10" r="3.2" /><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" /></>},
  {value: 'dark', label: 'Dark theme', icon: <path d="M15.5 12.4A6 6 0 0 1 7.6 4.5a6 6 0 1 0 7.9 7.9z" />},
]

export function ThemeToggle() {
  const choice = useSyncExternalStore(subscribe, stored, () => 'system' as ThemeChoice)
  // Strict Mode in development clears the attribute on remount; put it back before paint. It reads storage, not
  // `choice`: the hydration render uses the server snapshot ("system"), and applying that would flash the wrong
  // theme for someone who picked Dark on a light device. Re-runs on every change, so other tabs' picks apply too.
  useLayoutEffect(() => { apply(stored()) }, [choice])
  function pick(next: ThemeChoice) {
    try { if (next === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, next) } catch {}
    apply(next)
    window.dispatchEvent(new Event(THEME_EVENT))
  }
  return <div role="group" aria-label="Colour theme" className={s.group}>
    {OPTIONS.map(o => <button key={o.value} type="button" className={s.option} aria-pressed={choice === o.value}
      aria-label={o.label} title={o.label} onClick={() => pick(o.value)}>
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{o.icon}</svg>
    </button>)}
  </div>
}
