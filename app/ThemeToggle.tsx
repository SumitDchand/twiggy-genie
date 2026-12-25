'use client'
/**
 * R41: one sun/moon switch in every page header (replaces R38's System / Light / Dark buttons, owner request).
 *
 * - Until the person flips it, the page follows the device (prefers-color-scheme, live). Flipping it saves "light"
 *   or "dark" in localStorage on this device only (app/theme.ts), and that choice wins from then on.
 * - The thumb's position comes from <html data-theme>, which the pre-paint script sets, so it is right on the first
 *   frame. React's state only drives aria-checked and the label (useSyncExternalStore, "light" server snapshot).
 * - Accessibility: one <button role="switch"> named "Dark mode", aria-checked = dark. The visible focus ring is the
 *   global keyboard-only one, separate from the on/off look. Motion is disabled under prefers-reduced-motion.
 */
import {useLayoutEffect, useSyncExternalStore} from 'react'
import {readChoice, resolveTheme, THEME_EVENT, THEME_KEY, type Theme, type ThemeChoice} from './theme.ts'
import {Icon} from './icons.tsx'
import s from './theme.module.css'

const DARK = '(prefers-color-scheme: dark)'
const systemDark = () => typeof matchMedia === 'function' && matchMedia(DARK).matches

function stored(): ThemeChoice {
  try { return readChoice(localStorage.getItem(THEME_KEY)) } catch { return 'system' }
}
const current = (): Theme => resolveTheme(stored(), systemDark())
function apply() { document.documentElement.setAttribute('data-theme', current()) }
function subscribe(changed: () => void) {
  const media = typeof matchMedia === 'function' ? matchMedia(DARK) : null
  const onSystem = () => { if (stored() === 'system') apply(); changed() }
  window.addEventListener('storage', changed)
  window.addEventListener(THEME_EVENT, changed)
  media?.addEventListener('change', onSystem)
  return () => {
    window.removeEventListener('storage', changed)
    window.removeEventListener(THEME_EVENT, changed)
    media?.removeEventListener('change', onSystem)
  }
}

export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribe, current, () => 'light' as Theme)
  // Strict Mode in development clears the attribute on remount; put it back before paint (reads storage, not state).
  useLayoutEffect(() => { apply() }, [theme])
  function flip() {
    const next: Theme = current() === 'dark' ? 'light' : 'dark'
    try { localStorage.setItem(THEME_KEY, next) } catch {}
    apply()
    window.dispatchEvent(new Event(THEME_EVENT))
  }
  const dark = theme === 'dark'
  return <button type="button" role="switch" aria-checked={dark} aria-label="Dark mode" className={s.switch}
    title={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={flip}>
    <Icon name="sun" size={14} className={s.sun}/>
    <Icon name="moon" size={14} className={s.moon}/>
    <span className={s.thumb} aria-hidden="true"/>
  </button>
}
