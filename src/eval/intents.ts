// M6 evaluation scaffold (Claude-owned). Loads the organizer's sample intents and derives the
// profile that a run would send to POST /api/eval/token. Every value the dataset does not supply
// is reported as an assumption. It is never silently filled.
import {readFileSync} from 'node:fs'
import {ALLERGENS, DIETS, type Allergen, type Diet} from '../domain/types.ts'

export type Intent = {
  id:number
  profile:{diet:Diet, allergens:Allergen[], city:string, budget?:number}
  text:string
  expect:Record<string, unknown>
}
export type TokenProfile = {diet:Diet, allergens:Allergen[], city:string, budget:number}
export type Assumption = {field:'budget'|'address', value:number|null, source:'harness-default'|'server-estimate', note:string}

/** M1 profile fields. The organizer intents carry only diet, allergens, city and (once) budget. */
export const PROFILE_FIELDS = ['diet', 'allergens', 'city', 'budget', 'address'] as const
/** PROJECT_DECISIONS: use ₹500 only in the evaluation harness when an intent has no budget. Configurable. */
export const DEFAULT_BUDGET = 500

const isInt = (v:unknown, min = 0):v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min

/** Strict parse. A malformed row stops the run instead of being skipped or guessed. */
export function parseIntents(raw:unknown):Intent[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('intents: expected a non-empty array')
  const seen = new Set<number>()
  return raw.map((row, i) => {
    const where = `intents[${i}]`
    if (!row || typeof row !== 'object') throw new Error(where + ': not an object')
    const {id, profile, text, expect} = row as Record<string, unknown>
    if (!isInt(id, 1) || seen.has(id)) throw new Error(where + ': id must be a unique positive integer')
    seen.add(id)
    if (typeof text !== 'string' || !text.trim() || text.length > 1000) throw new Error(where + ': bad text')
    if (!expect || typeof expect !== 'object' || Array.isArray(expect)) throw new Error(where + ': bad expect')
    if (!profile || typeof profile !== 'object') throw new Error(where + ': bad profile')
    const p = profile as Record<string, unknown>
    if (!DIETS.includes(p.diet as Diet)) throw new Error(where + ': unknown diet')
    if (!Array.isArray(p.allergens) || !p.allergens.every(a => ALLERGENS.includes(a as Allergen)))
      throw new Error(where + ': unknown allergen')
    if (typeof p.city !== 'string' || !p.city.trim()) throw new Error(where + ': bad city')
    if (p.budget !== undefined && !isInt(p.budget)) throw new Error(where + ': bad budget')
    return {id, text, expect:expect as Record<string, unknown>,
      profile:{diet:p.diet as Diet, allergens:[...p.allergens] as Allergen[], city:p.city,
        ...(p.budget === undefined ? {} : {budget:p.budget as number})}}
  })
}

export function loadIntents(url = new URL('../../twiggy_genie_v1/intents.json', import.meta.url)):Intent[] {
  return parseIntents(JSON.parse(readFileSync(url, 'utf8')))
}

/** The token profile for one intent, with every missing field and assumption listed. */
export function tokenProfile(intent:Intent, defaultBudget = DEFAULT_BUDGET) {
  if (!isInt(defaultBudget)) throw new Error('defaultBudget must be a non-negative integer')
  const missing:string[] = []
  const assumptions:Assumption[] = []
  let budget = intent.profile.budget
  if (budget === undefined) {
    missing.push('budget')
    budget = defaultBudget
    assumptions.push({field:'budget', value:defaultBudget, source:'harness-default',
      note:'Intent profile has no budget. Harness default; it changes budget reconfirmation behaviour.'})
  }
  // The token contract has no address field. The server discloses a city-centre estimate.
  missing.push('address')
  assumptions.push({field:'address', value:null, source:'server-estimate',
    note:'No address in the intent or the token contract. Delivery ETA uses the server’s city-centre estimate.'})
  const profile:TokenProfile = {diet:intent.profile.diet, allergens:[...intent.profile.allergens], city:intent.profile.city, budget}
  return {profile, missing, assumptions}
}
