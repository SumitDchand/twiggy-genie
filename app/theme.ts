/**
 * R38: light and dark themes.
 *
 * The user picks System (default), Light or Dark. The choice is stored in localStorage on this device only (no
 * account setting, no cookie, nothing sent to the server). "System" follows the device's prefers-color-scheme
 * and changes live when the device switches.
 *
 * The resolved theme is written to <html data-theme="light|dark">, and global.css swaps the colour tokens on that
 * attribute. A tiny inline script in the root layout sets it before the first paint, so a dark-mode user never
 * sees a white flash (Next.js guide: "Preventing flash before hydration", node_modules/next/dist/docs).
 */
export type ThemeChoice = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

export const THEME_KEY = 'twiggy-theme'
export const THEME_EVENT = 'twiggy-theme-change'

/** A stored value is trusted only if it is exactly "light" or "dark"; anything else means System. */
export function readChoice(stored: string | null | undefined): ThemeChoice {
  return stored === 'light' || stored === 'dark' ? stored : 'system'
}

export function resolveTheme(choice: ThemeChoice, systemDark: boolean): Theme {
  return choice === 'system' ? (systemDark ? 'dark' : 'light') : choice
}

/**
 * Runs in <head> before the page paints. Kept tiny and self-contained (no imports exist at that point), and
 * wrapped in try/catch: storage can be blocked, in which case the page simply follows the system setting.
 */
export const THEME_SCRIPT = `(function(){try{var s=localStorage.getItem(${JSON.stringify(THEME_KEY)});` +
  `var t=s==="light"||s==="dark"?s:(window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");` +
  `document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`
