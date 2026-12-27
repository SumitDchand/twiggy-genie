// Sign-up password-strength meter: pure estimate, synthetic inputs only.
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import {MIN_LENGTH, passwordStrength} from '../../app/(genie)/passwordStrength.ts'

test('below the server minimum is always red "Too short" with a countdown', () => {
  assert.equal(MIN_LENGTH, 15)
  assert.deepEqual([passwordStrength('').level, passwordStrength('').bars], ['short', 0])
  const s = passwordStrength('k9#Lp2!vQx8$zR')
  assert.deepEqual([s.level, s.tone, s.hint], ['short', 'bad', '1 more character needed.'])
  assert.equal(passwordStrength('abc').hint, '12 more characters needed.')
})

test('predictable 15+ character passwords stay red', () => {
  for (const p of ['aaaaaaaaaaaaaaa', '123456789012345', 'qwertyuiopasdfg', 'passwordpassword', 'Password12345678',
    'abcdefghijklmnop', 'twiggygenie12345', 'thisismypassword1'])
    assert.deepEqual([passwordStrength(p).level, passwordStrength(p).tone], ['weak', 'bad'], p)
})

test('the username inside the password counts as predictable', () => {
  const p = 'synthetic_tester_77'
  assert.notEqual(passwordStrength(p).tone, 'bad')
  assert.equal(passwordStrength(p, 'synthetic_tester').tone, 'bad')
})

test('long passphrases and random-looking passwords turn green; few common words are amber', () => {
  assert.equal(passwordStrength('correct horse battery').tone, 'warn')
  for (const p of ['Correct horse battery staple', 'mango-river-tulip-77', 'k9#Lp2!vQx8$zR4m', 'purple elephant dances at 9pm!'])
    assert.equal(passwordStrength(p).tone, 'good', p)
  assert.equal(passwordStrength('k9#Lp2!vQx8$zR4m').level, 'very-strong')
})

test('the meter is sign-up only, accessible, and never sends or stores the password', () => {
  const page = fs.readFileSync(new URL('../../app/(genie)/account/page.tsx', import.meta.url), 'utf8')
  assert.match(page, /aria-describedby=\{mode==='signup'\?'password-strength':undefined\}/)
  assert.match(page, /<strong aria-live="polite">Password strength: \{strength\.label\}<\/strong>/)
  assert.match(page, /aria-hidden="true"/, 'bars are decorative; the text carries the level')
  const mod = fs.readFileSync(new URL('../../app/(genie)/passwordStrength.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(mod, /fetch|localStorage|sessionStorage|console\.|document\.cookie/)
})

test('R59 sign-up can show the password: masked by default, a labelled toggle, masked again on submit and mode switch', () => {
  const page = fs.readFileSync(new URL('../../app/(genie)/account/page.tsx', import.meta.url), 'utf8')
  assert.match(page, /const \[showPassword,setShowPassword\]=useState\(false\)/, 'masked by default')
  assert.match(page, /type=\{mode==='signup'&&showPassword\?'text':'password'\}/, 'only sign-up can unmask; log-in stays masked')
  assert.match(page, /<label htmlFor="account-password">Password<\/label>/, 'the field keeps its visible label')
  assert.match(page, /<button type="button" className=\{styles\.reveal\} aria-controls="account-password"/, 'a real button that does not submit')
  assert.match(page, /aria-label=\{showPassword\?'Hide password':'Show password'\}/, 'its name says what it does')
  assert.match(page, /aria-live="polite">\{showPassword\?'Your password is shown\.':'Your password is hidden\.'\}/, 'the state change is announced')
  assert.match(page, /spellCheck=\{false\}/, 'shown text is not sent to a spelling service')
  assert.match(page, /if \(busy\) return\n    setShowPassword\(false\)/, 'masked again on submit')
  assert.match(page, /setDraft\(\{username:'',password:''\}\);setShowPassword\(false\)/, 'masked again when switching to log-in')
  assert.match(page, /aria-describedby=\{mode==='signup'\?'password-strength':undefined\}/, 'the strength meter stays attached')
})
