// Live password-strength estimate for the sign-up form. Runs only in the browser on each keystroke; the password
// is never stored, logged or sent anywhere by this module. Guidance only: the server rule is unchanged (at least
// 15 characters), and no estimate can promise a password is uncrackable.
//
// Approach (after zxcvbn and NIST SP 800-63B): length matters most, so composition rules are not required.
// Predictable parts (common words, keyboard runs, alphabet or digit sequences, repeats, the username) count as
// roughly one guess each instead of one character each, then the remaining length is scored by character variety.

export const MIN_LENGTH = 15
export type Level = 'short'|'weak'|'fair'|'strong'|'very-strong'
export type Strength = {level:Level, bars:0|1|2|3|4, label:string, hint:string, tone:'bad'|'warn'|'good'}

const COMMON = ['password','passw0rd','qwerty','letmein','welcome','admin','login','iloveyou','monkey','dragon',
  'football','cricket','sunshine','princess','master','secret','superman','batman','trustno1','abc123','111111',
  '123123','654321','696969','000000','twiggy','genie','biryani','india','bharat','mumbai','delhi','bangalore',
  'bengaluru','chennai','hyderabad','pune','summer','winter','hello','freedom','whatever','shadow','killer']
const RUNS = ['qwertyuiop','asdfghjkl','zxcvbnm','1234567890','0987654321','abcdefghijklmnopqrstuvwxyz','zyxwvutsrqponmlkjihgfedcba']

/** Collapse predictable parts; each collapsed part becomes one placeholder symbol. */
function simplify(password:string, username:string):string[] {
  let s = password.toLowerCase()
  const placeholder = '\u0001'
  const name = username.trim().toLowerCase()
  if (name.length >= 3) s = s.split(name).join(placeholder)
  for (const word of COMMON) s = s.split(word).join(placeholder)
  for (const run of RUNS) for (let len = run.length; len >= 4; len--)
    for (let i = 0; i + len <= run.length; i++) s = s.split(run.slice(i, i + len)).join(placeholder)
  return [...s]
}

/** Guessing difficulty in bits: random-looking characters score by variety; letters inside words score like
 *  English text (about 2.5 bits each); repeats and small steps (aaa, 2468) score almost nothing. */
function score(chars:string[], perChar:number):number {
  let total = 0
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i].codePointAt(0)!, prev = chars[i - 1]?.codePointAt(0), prev2 = chars[i - 2]?.codePointAt(0)
    if (prev !== undefined && c === prev && prev2 === c) continue
    if (prev !== undefined && prev2 !== undefined && c - prev === prev - prev2 && Math.abs(c - prev) <= 2) { total += perChar / 4; continue }
    let a = i, z = i
    while (a > 0 && /[a-z]/.test(chars[a - 1])) a--
    while (z < chars.length - 1 && /[a-z]/.test(chars[z + 1])) z++
    total += /[a-z]/.test(chars[i]) && z - a + 1 >= 4 ? Math.min(2.5, perChar) : perChar
  }
  return total
}

function pool(password:string):number {
  let size = 0
  if (/[a-z]/.test(password)) size += 26
  if (/[A-Z]/.test(password)) size += 26
  if (/[0-9]/.test(password)) size += 10
  if (/[ ]/.test(password)) size += 1
  if (/[!-/:-@[-`{-~]/.test(password)) size += 33
  if (/[^\x00-\x7f]/.test(password)) size += 100
  return Math.max(size, 10)
}

/** Rough guessing difficulty in bits. Exported for tests. */
export function bits(password:string, username = ''):number {
  if (!password) return 0
  const unique = new Set([...password.toLowerCase()]).size
  const estimate = score(simplify(password, username), Math.log2(pool(password)))
  return unique < 5 ? Math.min(estimate, 30) : estimate
}

export function passwordStrength(password:string, username = ''):Strength {
  const length = [...password].length
  if (length < MIN_LENGTH) {
    const left = MIN_LENGTH - length
    return {level:'short', bars:length ? 1 : 0, tone:'bad', label:'Too short',
      hint:length ? left + ' more character' + (left === 1 ? '' : 's') + ' needed.' : 'Use at least ' + MIN_LENGTH + ' characters.'}
  }
  const b = bits(password, username)
  if (b < 50) return {level:'weak', bars:1, tone:'bad', label:'Weak',
    hint:'Easy to guess. Avoid repeats, sequences, common words and your username; try a few unrelated words.'}
  if (b < 65) return {level:'fair', bars:2, tone:'warn', label:'Fair', hint:'Add another unrelated word or more length to make it stronger.'}
  if (b < 85) return {level:'strong', bars:3, tone:'good', label:'Strong', hint:'Good length and variety.'}
  return {level:'very-strong', bars:4, tone:'good', label:'Very strong', hint:'Hard to guess. Keep it unique to this site.'}
}
