// R38: light / dark theme choice and the pre-paint script.
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import {readFileSync} from 'node:fs'
import {readChoice, resolveTheme, THEME_KEY, THEME_SCRIPT} from '../../app/theme.ts'

test('R38 theme choice: only "light" or "dark" are trusted; anything else follows the device', () => {
  assert.equal(readChoice('light'), 'light')
  assert.equal(readChoice('dark'), 'dark')
  for (const v of [null, undefined, '', 'system', 'DARK', 'dark;', '<script>']) assert.equal(readChoice(v as string | null), 'system')
  assert.equal(resolveTheme('system', true), 'dark')
  assert.equal(resolveTheme('system', false), 'light')
  assert.equal(resolveTheme('light', true), 'light')
  assert.equal(resolveTheme('dark', false), 'dark')
})

function runScript({stored, systemDark, storageThrows = false}: {stored?: string | null, systemDark: boolean, storageThrows?: boolean}) {
  const attrs: Record<string, string> = {}
  const context = {
    localStorage: {getItem: (k: string) => { if (storageThrows) throw Error('blocked'); return k === THEME_KEY ? stored ?? null : null }},
    matchMedia: (q: string) => ({matches: q === '(prefers-color-scheme: dark)' && systemDark}),
    document: {documentElement: {setAttribute: (k: string, v: string) => { attrs[k] = v }}},
  }
  ;(context as Record<string, unknown>).window = context
  vm.runInNewContext(THEME_SCRIPT, context)
  return attrs['data-theme']
}

test('R38 pre-paint script: saved choice wins, otherwise the device setting; blocked storage never throws', () => {
  assert.equal(runScript({stored: 'dark', systemDark: false}), 'dark')
  assert.equal(runScript({stored: 'light', systemDark: true}), 'light')
  assert.equal(runScript({stored: null, systemDark: true}), 'dark')
  assert.equal(runScript({stored: null, systemDark: false}), 'light')
  assert.equal(runScript({stored: 'purple', systemDark: true}), 'dark')
  assert.equal(runScript({storageThrows: true, systemDark: true}), undefined) // caught: the page keeps the light default
})

test('R38 styles: every component colour is a token, and the dark theme defines each token the light one does', () => {
  const css = readFileSync(new URL('../../app/global.css', import.meta.url), 'utf8')
  const block = (sel: string) => css.slice(css.indexOf(sel)).split('\n}')[0]
  const names = (b: string) => new Set([...b.matchAll(/(--[a-z0-9-]+)\s*:/g)].map(m => m[1]))
  const light = names(block(':root {')), dark = names(block(':root[data-theme=dark] {'))
  // Shape, motion and font tokens are theme-independent; every colour token must have a dark value.
  const shared = /^--(radius|control|ease|dur|font|mono|focus-width|focus-offset|ring-field)/
  const missing = [...light].filter(n => !shared.test(n) && !dark.has(n))
  assert.deepEqual(missing, [], 'dark theme lacks: ' + missing.join(', '))
  for (const file of ['../../app/(genie)/account/account.module.css', '../../app/(genie)/preview.module.css', '../../app/theme.module.css']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(text, /#[0-9a-f]{3,8}\b|rgba?\(/i, file + ' has a raw colour')
  }
  // R41: the Genie page uses tokens only (the activity status icons moved from raw dots to --success/--running/--warn).
  const genie = readFileSync(new URL('../../app/(genie)/genie/genie.module.css', import.meta.url), 'utf8')
  assert.deepEqual([...genie.matchAll(/#[0-9a-f]{3,8}\b|rgba?\(/gi)].map(m => m[0]), [])
})
