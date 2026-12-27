'use client'

// R48: the default budget as a progress bar (owner picked "Option 1: Progress Bar"): spent / budget, a bar,
// and what is left or over. role=meter (not progressbar): it is a level, not a task finishing. The bar caps at
// 100 %; going over is said in words and colour, never by colour alone.
// R58: at or above the budget, "Budget reached" and a small + open an inline "Increase budget" field in the cart
// (never a pop-up). Only Apply changes anything: the signed-in person's own saved budget. A group's friends see the
// host's budget without the + ("Only the host can change the budget").
import {useId, useRef, useState, type FormEvent} from 'react'
import s from './genie.module.css'
import {Icon} from '../../icons.tsx'
import {budgetReached, parseBudget, suggestedBudget} from '../group/live.ts'

const money = (n:number) => '₹' + n.toLocaleString('en-IN')

type Props = {
  total:number, budget:number,
  /** Present for the person whose budget this is (an individual cart, or the host of a group). */
  onApply?:(amount:number) => Promise<string|null>,
  /** A friend viewing the host's group cart. */
  guest?:boolean,
  disabled?:boolean,
  /** A budget just saved by the page (kept by the page, so the note survives a redraw of the cart). */
  saved?:number|null,
}

export function BudgetBar({total, budget, onApply, guest, disabled, saved}:Props) {
  const over = total > budget
  const reached = budgetReached(total, budget)
  const pct = budget > 0 ? Math.min(100, Math.round(total / budget * 100)) : 100
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState<number|null>(null)
  const plus = useRef<HTMLButtonElement>(null)
  const id = useId()
  function start() {
    setDraft(suggestedBudget(total, budget).toLocaleString('en-IN')); setError(''); setDone(null); setOpen(true)
  }
  function cancel() {
    setOpen(false); setError('')
    requestAnimationFrame(() => plus.current?.focus())
  }
  async function apply(e:FormEvent) {
    e.preventDefault()
    if (!onApply || saving) return
    const read = parseBudget(draft, budget)
    if (!read.ok) { setError(read.message); return }
    setSaving(true); setError('')
    const problem = await onApply(read.amount)
    setSaving(false)
    if (problem) { setError(problem); return }
    setOpen(false); setDone(read.amount)
  }
  // R59 (owner's reference design): while increasing, the section is outlined, "Budget reached" moves into the
  // heading row, and one compact row (label, ₹ field, Cancel, Apply) sits under a divider, with current → new below.
  const next = parseBudget(draft, budget)
  return <section className={s.budget} aria-label="Budget" data-over={over || undefined} data-reached={reached || undefined} data-editing={open || undefined}>
    <div className={s.budgetHead}><span><Icon name="wallet" size={16}/> Budget</span>
      <span className={s.budgetEnd}><b className="num">{money(total)} / {money(budget)}</b>
        {open && reached && <span className={s.reachedPill}>Budget reached</span>}
        {reached && onApply && !open && <button type="button" ref={plus} className={s.budgetPlus} disabled={disabled}
          aria-label="Increase budget" aria-expanded={false} aria-controls={id} title="Increase budget" onClick={start}><Icon name="plus" size={14}/></button>}</span></div>
    {!open && <><div className={s.bar} role="meter" aria-label="Budget used" aria-valuemin={0} aria-valuemax={budget} aria-valuenow={Math.min(total, budget)}
      aria-valuetext={money(total) + ' of ' + money(budget) + (over ? ', over budget' : '')}><span style={{width:pct + '%'}}/></div>
    <p className={over ? s.over : s.meta}>{reached && <span className={s.reached}><Icon name="alert" size={13}/> Budget reached</span>}
      {over ? money(total - budget) + ' over budget' : money(budget - total) + ' remaining'}</p>
    </>}
    {reached && onApply && !open && <p className={s.meta}>Would you like to increase it? Tap + to enter a higher budget.</p>}
    {reached && guest && <p className={s.meta}>Only the host can change the budget.</p>}
    {open && <form id={id} className={s.budgetEdit} onSubmit={e => void apply(e)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); cancel() } }}>
      <label htmlFor={id + '-amount'}>Increase budget</label>
      <span className={s.rupee}><span aria-hidden="true">₹</span>
        <input id={id + '-amount'} autoFocus inputMode="numeric" autoComplete="off" maxLength={11} value={draft} disabled={saving}
          aria-invalid={!!error || undefined} aria-describedby={id + '-change ' + id + '-help'} onChange={e => setDraft(e.target.value)}/></span>
      <button type="button" className={s.secondary} disabled={saving} onClick={cancel}>Cancel</button>
      <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Apply'}</button>
      <p id={id + '-change'} className={s.budgetChange + ' num'}><span>Current: <b>{money(budget)}</b></span><span aria-hidden="true" className={s.budgetArrow}><Icon name="arrowRight" size={14}/></span><span className={s.srOnly}> to </span>
        <span>New: <b>{next.ok ? money(next.amount) : '—'}</b></span></p>
      <small id={id + '-help'} className={s.budgetHelp}>Saved to your delivery profile only when you tap Apply.</small>
      {error && <p className={s.warning} role="alert">{error}</p>}
    </form>}
    {(done ?? saved ?? null) !== null && !open && <p className={s.meta} role="status">Budget is now {money((done ?? saved)!)}, saved to your delivery profile.</p>}
  </section>
}

/** The signed-in person's own saved budget, through the profile's edit key (src/auth/accounts.ts, action=budget). */
export async function saveBudget(amount:number):Promise<string|null> {
  try {
    const current = await fetch('/api/auth', {cache:'no-store', redirect:'error'})
    if (current.status === 401) return 'Your session ended. Log in again.'
    if (!current.ok) return 'Couldn’t read your profile. Try again.'
    const {editKey} = await current.json() as {editKey?:unknown}
    if (typeof editKey !== 'string') return 'Couldn’t read your profile. Try again.'
    const res = await fetch('/api/auth', {method:'POST', body:new URLSearchParams({action:'budget', budget:String(amount), editKey}), cache:'no-store', redirect:'error'})
    if (res.ok) return null
    return res.status === 409 ? 'Your profile changed in the meantime. Try again.' : res.status === 401 ? 'Your session ended. Log in again.' : 'Couldn’t change the budget. Try again.'
  } catch { return 'Couldn’t reach Twiggy. Check your connection and try again.' }
}
