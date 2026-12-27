'use client'

import {useEffect,useState,useSyncExternalStore,type FormEvent} from 'react'
import {RETURN_KEY,returnPath} from '../group/link.ts'
import Link from 'next/link'
import {useRouter} from 'next/navigation'
import {CITIES} from '../../../src/domain/types.ts'
import {announceAccountChange,noticeFor} from '../session.ts'
import {accountAllergyNotice} from '../allergyNotice.ts'
import {passwordStrength} from '../passwordStrength.ts'
import styles from './account.module.css'
import {Avatar,ProfileBadge} from '../group/People.tsx'
import {ThemeToggle} from '../../ThemeToggle.tsx'
import {MainNav} from '../MainNav.tsx'
import {Icon} from '../../icons.tsx'

type Snapshot = {
  profile:{city:string,address:string,diet:string,allergens:string[],budget:number,allergenAck?:boolean}
  unsupported:string[]
  editKey:string
  icon?:{letter:string,tone:number,name:string}
}
/** R59: the signed-in profile's sections. Review order's Edit links open #delivery, #budget and #food. */
export const PROFILE_SECTIONS = [
  {id:'profile', label:'Profile', icon:'user'}, {id:'delivery', label:'Delivery', icon:'mapPin'}, {id:'budget', label:'Budget', icon:'wallet'},
  {id:'food', label:'Food', icon:'leaf'}, {id:'account', label:'Account', icon:'shield'},
] as const
const EDITABLE = new Set(['delivery', 'budget', 'food'])
const DIET_LABELS:Record<string,string> = {veg:'Vegetarian', nonveg:'Non-veg', jain:'Jain', eggetarian:'Eggetarian'}
const onHash = (f:() => void) => { window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f) }
type Mode = 'loading'|'login'|'signup'|'update'|'unavailable'
const messages:Record<string,string> = {
  LOGIN_FAILED:'Check your username and password, then try again.',
  NAME_TAKEN:'That username is taken. Choose another or log in.',
  INVALID:'Check the required fields. Separate allergens with commas and use whole rupees for your budget.',
  REFRESH:'Your profile or session changed. Reload before editing again.',
  AMBIGUOUS_SESSION:'More than one session cookie was sent. Logout could not be confirmed.',
  SLOW_DOWN:'Too many attempts. Wait a minute before trying again.',
  ORIGIN:'This address is not enabled for account changes.',
  UNAVAILABLE:'Account service unavailable. Reload before trying again.',
}
export default function Account() {
  const [mode,setMode]=useState<Mode>('loading')
  const [saved,setSaved]=useState<Snapshot|null>(null)
  const [message,setMessage]=useState('')
  // R40: 'ok' messages (saved, signed out) are shown in green, problems in the warning colour; justSaved offers the way on.
  const [tone,setTone]=useState<'ok'|'problem'>('problem')
  const [justSaved,setJustSaved]=useState(false)
  const router=useRouter()
  const [busy,setBusy]=useState(false)
  // Sign-up only: the password stays in this component for the live strength meter and is never stored or sent by it.
  const [draft,setDraft]=useState({username:'',password:''})
  // R59: sign-up can show the password to check it; masked by default and masked again on submit or a mode switch.
  const [showPassword,setShowPassword]=useState(false)
  const strength=passwordStrength(draft.password,draft.username)
  const profile=saved?.profile
  const hash=useSyncExternalStore(onHash,()=>window.location.hash.slice(1),()=>'')
  // R59: an Edit link (/account#food) or a section link lands on that section once the profile has loaded, and puts
  // the cursor in its first field; the summary and account sections only scroll.
  useEffect(()=>{
    if (mode!=='update'||!PROFILE_SECTIONS.some(x=>x.id===hash)) return
    const frame=requestAnimationFrame(()=>{
      const target=document.getElementById(hash)
      target?.scrollIntoView({block:'start'})
      if (EDITABLE.has(hash)) target?.querySelector<HTMLElement>('input:not([type=hidden]),select')?.focus({preventScroll:true})
    })
    return ()=>cancelAnimationFrame(frame)
  },[mode,hash])
  useEffect(()=>{
    const abort=new AbortController()
    fetch('/api/auth',{signal:abort.signal,cache:'no-store',redirect:'error'}).then(async res=>{
      if (res.status===401) return setMode('login')
      if (!res.ok) throw Error()
      const current=await res.json()
      if (!abort.signal.aborted) { setSaved(current);setMode('update') }
    }).catch(()=>{if (!abort.signal.aborted) setMode('unavailable')})
    return ()=>abort.abort()
  },[])
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setShowPassword(false)
    const body=new URLSearchParams()
    new FormData(e.currentTarget).forEach((value,name)=>body.append(name,String(value)))
    setBusy(true)
    setMessage('');setJustSaved(false);setTone('problem')
    try {
      const res=await fetch('/api/auth',{method:'POST',body,redirect:'error',cache:'no-store'})
      const data=await res.json()
      if (!res.ok) {
        if (data.error==='SIGNED_OUT') {
          setSaved(null);setMode('login');setMessage('Your session ended. Log in again.')
        } else setMessage(messages[data.error]??messages.UNAVAILABLE)
        return
      }
      // Other open Genie tabs drop in-flight results and resync: a new session (R21) or a saved profile (R25).
      const notice=noticeFor(body.get('action'),res.status,data)
      if (notice) announceAccountChange(undefined,notice)
      setTone('ok')
      if (data.signedOut) {setSaved(null);setMode('login');setMessage('You’re signed out.')}
      else if (mode==='update') {setSaved(data);setMessage('Delivery profile saved.');setJustSaved(true)}
      else {
        // R40: after signing up or logging in, ordering is the next step, so go straight to Genie.
        setDraft({username:'',password:''});setSaved(data);setMode('update');setMessage('You’re signed in. Opening Genie…')
        // R42: a friend who opened a group link before logging in goes back to it (exact link shape only).
        const back=returnPath(sessionStorage.getItem(RETURN_KEY));sessionStorage.removeItem(RETURN_KEY)
        router.push(back??'/genie')
      }
    } catch {setMessage(messages.UNAVAILABLE)}
    finally {setBusy(false)}
  }
  return <main className={styles.page}>
    <header><Link href="/" className={styles.name}>Twiggy Genie</Link><div className={styles.end}>
      <MainNav/>
      <ProfileBadge/><ThemeToggle/></div></header>
    <section>
      <div className={styles.intro}>
        <h1>{mode==='signup'?'Make it yours.':mode==='login'?'Welcome back.':'Your table.'}</h1>
        <p>Save a delivery address, set your budget and tell Genie which foods to avoid.</p>
        {saved && <aside id="profile" aria-labelledby="profile-title" className={styles.summary}>
          <h2 id="profile-title">Your profile</h2>
          <dl>
            <dt><Icon name="mapPin" size={15}/> Delivering to</dt><dd>{saved.profile.address}, {saved.profile.city}</dd>
            <dt><Icon name="leaf" size={15}/> Diet</dt><dd>{DIET_LABELS[saved.profile.diet]??saved.profile.diet}</dd>
            <dt><Icon name="shield" size={15}/> Allergens</dt><dd>{saved.profile.allergens.length?saved.profile.allergens.join(', '):'None saved'}</dd>
            <dt><Icon name="wallet" size={15}/> Default budget</dt><dd className="num">₹{saved.profile.budget.toLocaleString('en-IN')}</dd>
          </dl>
          <p>Travel times use an estimated city centre. Your street address is saved for the order preview.</p>
          {accountAllergyNotice(saved.profile.allergens,saved.unsupported,saved.profile.allergenAck) &&
            <p role={saved.profile.allergenAck?'note':'alert'}>{accountAllergyNotice(saved.profile.allergens,saved.unsupported,saved.profile.allergenAck)}</p>}
          {saved.unsupported.length>0 && <p role="alert">Ordering paused. The menu cannot verify these restrictions — {saved.unsupported.join(', ')}. Keep any restrictions you need.</p>}
        </aside>}
      </div>
      <div className={styles.panel}>
        {mode==='update' && saved && <nav aria-label="Profile sections" className={styles.subnav}>
          {PROFILE_SECTIONS.map(x=><a key={x.id} href={'#'+x.id} aria-current={hash===x.id?'location':undefined}><Icon name={x.icon} size={15}/>{x.label}</a>)}
        </nav>}
        {mode==='loading'?<p role="status">Checking your session…</p>:mode==='unavailable'?<p role="alert">{messages.UNAVAILABLE}</p>:<>
          <form key={saved?.editKey??mode} onSubmit={submit} method="post" action="/api/auth">
            <input type="hidden" name="action" value={mode}/>
            {saved && <input type="hidden" name="editKey" value={saved.editKey}/>}
            {mode==='update'?<>
              <fieldset id="delivery" disabled={busy} className={styles.section}>
                <legend><Icon name="mapPin" size={17}/> Delivery</legend>
                <label>Delivery address<input name="address" required maxLength={180} autoComplete="street-address" defaultValue={profile?.address}/></label>
                <label>City<select required name="city" defaultValue={profile?.city??''}>
                  <option value="" disabled>Choose city</option>{CITIES.map(city=><option key={city}>{city}</option>)}
                </select></label>
              </fieldset>
              <fieldset id="budget" disabled={busy} className={styles.section}>
                <legend><Icon name="wallet" size={17}/> Budget</legend>
                <label>Default budget (₹)<input required type="number" name="budget" min="0" step="1" inputMode="numeric" defaultValue={profile?.budget}/>
                  <small>An order over it needs a second yes before it’s placed. A group order uses the host’s budget.</small></label>
              </fieldset>
              <fieldset id="food" disabled={busy} className={styles.section}>
                <legend><Icon name="leaf" size={17}/> Food preferences</legend>
                <label>Diet<select required name="diet" defaultValue={profile?.diet??''}>
                  <option value="" disabled>Choose diet</option><option value="veg">Vegetarian</option>
                  <option value="nonveg">Non-veg</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option>
                </select></label>
                <label>Allergens<input name="allergens" maxLength={512} defaultValue={profile?.allergens.join(', ')} placeholder="Peanut, soy"/>
                  <small>Separate with commas. Leave blank only if none. We check menu tags and cannot verify kitchen cross-contact.</small></label>
                <label className={styles.check}><input type="checkbox" name="allergenAck" value="yes" defaultChecked={profile?.allergenAck}/>
                  <span><strong>Don’t ask me before adding a dish</strong> Genie always leaves out dishes the menu labels with my allergens.
                    I understand labels can be missing, and Genie can’t check the kitchen for traces, so a dish it shows may still contain them.
                    When this is off, Genie asks me once in each chat before adding a dish.</span></label>
              </fieldset>
              <button disabled={busy}>{busy?'Please wait…':'Save changes'}</button>
            </>:<fieldset disabled={busy}>
              <legend>{mode==='signup'?'Create your account':'Log in'}</legend>
              <label>Username<input required name="username" autoComplete="username" pattern="[A-Za-z0-9_]{3,32}" maxLength={32}
                onChange={e=>mode==='signup'&&setDraft(d=>({...d,username:e.target.value}))}/>
                <small>3–32 letters, numbers or underscores</small></label>
              <div className={styles.field}><label htmlFor="account-password">Password</label>
                <span className={styles.passwordRow}>
                  {/* Shown as text only on request: no spellcheck or autocorrect then, so nothing typed is sent to a spelling service. */}
                  <input id="account-password" required type={mode==='signup'&&showPassword?'text':'password'} name="password"
                    autoComplete={mode==='login'?'current-password':'new-password'} autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    minLength={mode==='signup'?15:1} maxLength={256} aria-describedby={mode==='signup'?'password-strength':undefined}
                    onChange={e=>mode==='signup'&&setDraft(d=>({...d,password:e.target.value}))}/>
                  {mode==='signup' && <button type="button" className={styles.reveal} aria-controls="account-password"
                    aria-label={showPassword?'Hide password':'Show password'} onClick={()=>setShowPassword(v=>!v)}>
                    <Icon name={showPassword?'eyeOff':'eye'} size={17}/><span aria-hidden="true">{showPassword?'Hide':'Show'}</span></button>}
                </span>
                {mode==='signup' && <span className={styles.srOnly} aria-live="polite">{showPassword?'Your password is shown.':'Your password is hidden.'}</span>}
                {mode==='signup' && <span id="password-strength" className={styles.strength} data-tone={draft.password?strength.tone:undefined}>
                  <span className={styles.bars} aria-hidden="true">{[1,2,3,4].map(n=><span key={n} data-on={n<=strength.bars||undefined}/>)}</span>
                  {draft.password
                    ? <small><strong aria-live="polite">Password strength: {strength.label}</strong> · {strength.hint}</small>
                    : <small>Use at least 15 characters. A few unrelated words work well.</small>}
                </span>}</div>
              {mode!=='login' && <>
                <label>Delivery address<input name="address" required maxLength={180} autoComplete="street-address" defaultValue={profile?.address}/></label>
                <div className={styles.pair}>
                  <label>City<select required name="city" defaultValue={profile?.city??''}>
                    <option value="" disabled>Choose city</option>{CITIES.map(city=><option key={city}>{city}</option>)}
                  </select></label>
                  <label>Diet<select required name="diet" defaultValue={profile?.diet??''}>
                    <option value="" disabled>Choose diet</option><option value="veg">Vegetarian</option>
                    <option value="nonveg">Non-veg</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option>
                  </select></label>
                </div>
                <label>Allergens<input name="allergens" maxLength={512} defaultValue={profile?.allergens.join(', ')} placeholder="Peanut, soy"/>
                  <small>Separate with commas. Leave blank only if none. We check menu tags and cannot verify kitchen cross-contact.</small></label>
                <label className={styles.check}><input type="checkbox" name="allergenAck" value="yes" defaultChecked={profile?.allergenAck}/>
                  <span><strong>Don’t ask me before adding a dish</strong> Genie always leaves out dishes the menu labels with my allergens.
                    I understand labels can be missing, and Genie can’t check the kitchen for traces, so a dish it shows may still contain them.
                    When this is off, Genie asks me once in each chat before adding a dish.</span></label>
                <label>Default budget (₹)<input required type="number" name="budget" min="0" step="1" inputMode="numeric" defaultValue={profile?.budget}/></label>
              </>}
              <button>{busy?'Please wait…':mode==='signup'?'Create account':'Log in'}</button>
            </fieldset>}
          </form>
          {/* R40: the result of a submit, and the way on, sit right under the button that caused it; Log out comes last. */}
          <div role="status" aria-live="polite" data-tone={tone}>{message}</div>
          {justSaved && <Link href="/genie" className={styles.next}>Open Genie <span aria-hidden="true">→</span></Link>}
          {saved?<section id="account" aria-labelledby="account-title" className={styles.account}>
            <h2 id="account-title"><Icon name="shield" size={17}/> Account</h2>
            <p className={styles.who}>{saved.icon&&<Avatar letter={saved.icon.letter} tone={saved.icon.tone}/>}
              <span>Signed in as <strong>{saved.icon?.name??'you'}</strong></span></p>
            <form onSubmit={submit} method="post" action="/api/auth">
              <input type="hidden" name="action" value="logout"/><button className={styles.logout} disabled={busy}><Icon name="logOut" size={16}/>Log out</button>
            </form>
          </section>:<button className={styles.link} disabled={busy} type="button"
            onClick={()=>{setMode(mode==='signup'?'login':'signup');setMessage('');setDraft({username:'',password:''});setShowPassword(false)}}>
            {mode==='signup'?'Already registered? Log in':'New to Twiggy? Create an account'}</button>}
        </>}
      </div>
    </section>
  </main>
}
