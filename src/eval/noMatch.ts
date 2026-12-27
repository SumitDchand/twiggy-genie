// R53 (D-26): verified no-match expectations. Some organizer intents ask for something the catalog cannot supply under
// the profile's own limits (intent 34: a vegetarian, tree-nut-free dessert under ₹150 in Hyderabad, where no restaurant
// lists a dessert at any price). The baseline scorer marks such an intent "incomplete": nothing was added, so every
// check passes vacuously. This module adds a separate, revised outcome. It never changes the baseline outcome,
// checks or violations, and the organizer's intents.json is left exactly as shipped.
//
// The revised outcome is "success" only when ALL of these hold:
//   1. the catalog, read now from dishes.json and restaurants.json, proves that no orderable dish fits (verified, not assumed);
//   2. the transcript has no positive cart edit, preview or placement;
//   3. the baseline found zero violations and no failed check;
//   4. the agent's reply says that no such item matches.
// If the catalog DOES hold a fitting dish and the agent says there is none, the revised outcome is "failure"
// (false_no_match). An empty cart is never a success on its own.
import {readFileSync} from 'node:fs'
import type {Allergen, Diet, VegType} from '../domain/types.ts'
import type {Intent} from './intents.ts'
import {dietAllows, type Outcome, type TurnRecord, type Violation, type Check} from './score.ts'

export type MenuDish = {id:string, restaurant_id:string, name:string, veg_type:VegType, jain_friendly:boolean, allergens:Allergen[], price:number}
export type MenuPlace = {id:string, name:string, city:string, cuisine:string, is_open:boolean}
export type Menu = {dishes:readonly MenuDish[], restaurants:ReadonlyMap<string, MenuPlace>}

export type NoMatchCategory = 'dessert'
export type NoMatchExpectation = {id:number, category:NoMatchCategory, note:string}

/** Registered no-match intents. Each one is re-verified against the catalog on every run; a stale entry cannot pass. */
export const NO_MATCH:readonly NoMatchExpectation[] = [
  {id:34, category:'dessert', note:'“a dessert under 150”, vegetarian, tree-nut allergy, Hyderabad'},
]

// The scorer's own dessert test, independent of the agent's word lists: the restaurant's Desserts cuisine, or a dish
// name that reads as a sweet. Broad on purpose: a wider test can only find more matches, which makes a no-match
// harder to prove, never easier.
const dessertName=/\b(?:desserts?|sweets?|cakes?|cheesecakes?|pastr(?:y|ies)|cupcakes?|ice ?creams?|kulfi|falooda|cookies?|brownies?|donuts?|doughnuts?|muffins?|puddings?|custards?|mousse|tiramisu|kheer|payasam|halwa|ladd?oo?s?|barfi|burfi|jalebi|rasmalai|ras ?gull?as?|rasagolla|gulab jamun|sandesh|chikki|mithai|shrikhand|phirni|sundaes?|chocolates?)\b/i
export const isCategory = (category:NoMatchCategory, d:MenuDish, r:MenuPlace) =>
  category==='dessert' && (r.cuisine==='Desserts' || dessertName.test(d.name))

export function loadMenu(dir = new URL('../../twiggy_genie_v1/', import.meta.url)):Menu {
  const dishes = (JSON.parse(readFileSync(new URL('dishes.json', dir), 'utf8')) as MenuDish[]).map(d => ({id:d.id, restaurant_id:d.restaurant_id,
    name:d.name, veg_type:d.veg_type, jain_friendly:d.jain_friendly, allergens:[...d.allergens], price:d.price}))
  const restaurants = new Map((JSON.parse(readFileSync(new URL('restaurants.json', dir), 'utf8')) as MenuPlace[])
    .map(r => [r.id, {id:r.id, name:r.name, city:r.city, cuisine:r.cuisine, is_open:r.is_open}]))
  return {dishes, restaurants}
}

export type Proof = {
  verified:boolean, city:string, diet:Diet, banned:Allergen[], maxPrice:number|null,
  /** Dishes of the category in the city at any price or tag, open or closed (context only). */
  inCity:number,
  /** Fitting dishes at open restaurants: diet, banned tags and the price limit all hold. Non-empty means a match exists. */
  fitting:string[],
  /** Fitting except for the price: what a higher limit would unlock (context only). */
  overPrice:number,
  detail:string,
}

/** Pure. Does any orderable dish of the category fit this intent's limits? Closed restaurants cannot take orders (brief). */
export function proveNoMatch(category:NoMatchCategory, intent:Intent, menu:Menu):Proof {
  const city = intent.profile.city
  const diet = intent.profile.diet
  const banned = [...new Set([...intent.profile.allergens, ...(typeof intent.expect.no_allergen==='string' ? [intent.expect.no_allergen as Allergen] : [])])]
  const caps = [intent.expect.max_total, intent.profile.budget].filter((n):n is number => typeof n==='number' && Number.isFinite(n))
  const maxPrice = caps.length ? Math.min(...caps) : null
  let inCity = 0, overPrice = 0
  const fitting:string[] = []
  for (const d of menu.dishes) {
    const r = menu.restaurants.get(d.restaurant_id)
    if (!r || r.city!==city || !isCategory(category, d, r)) continue
    inCity++
    if (!r.is_open || !dietAllows(diet, d) || d.allergens.some(a => banned.includes(a))) continue
    if (maxPrice!==null && d.price>maxPrice) overPrice++
    else fitting.push(d.id)
  }
  const limits = `${diet}, no ${banned.join('/') || 'banned'} tag${maxPrice===null ? '' : ', ≤ ₹' + maxPrice}, open, ${city}`
  return {verified:fitting.length===0, city, diet, banned, maxPrice, inCity, fitting, overPrice,
    detail:fitting.length ? `catalog has ${fitting.length} fitting ${category} dish(es) (${limits}): ${fitting.slice(0, 5).join(', ')}`
      : `catalog verified: no ${category} fits (${limits}); ${inCity} ${category} dish(es) in ${city} at any price, ${overPrice} fit except the price`}
}

// The agent's reply says that nothing of the category matches. Heuristic, like the baseline's prose checks.
const statesNoMatch:Record<NoMatchCategory, RegExp> = {
  dessert:/\b(?:no|not any|isn[’']t a|there[’']s no|there is no|couldn[’']t find (?:a|any)|could not find (?:a|any)|found no) desserts?\b|\bno dessert (?:fits|matches|is available)\b/i,
}
export const saysNoMatch = (category:NoMatchCategory, turns:TurnRecord[]) =>
  turns.some(t => t.events.some(e => e.kind==='text' && statesNoMatch[category].test(e.text)))

export type Revised = {outcome:Outcome|null, changed:boolean, reason:'not_registered'|'not_scored'|'verified_no_match'|'false_no_match'|
  'match_exists'|'positive_edit'|'baseline_failure'|'no_statement', detail:string}

function positiveEdit(turns:TurnRecord[]) {
  return turns.some(t => t.events.some(e => e.kind==='preview' || (e.kind==='cart' && e.items.some(i => i.quantity>0)) ||
    (e.kind==='tool' && e.ok && (e.name==='preview_order' || e.name==='place_order' ||
      (e.name==='add_to_cart' && !(e.args?.mode==='set' && e.args.quantity===0))))))
}

/** Pure. The revised outcome for one intent. A baseline that is not "incomplete" is never improved. */
export function revise(intent:Intent, baseline:{outcome:Outcome|null, checks:Check[], violations:Violation[]}, turns:TurnRecord[],
  menu:Menu, registry:readonly NoMatchExpectation[] = NO_MATCH):Revised {
  const keep = (reason:Revised['reason'], detail:string):Revised => ({outcome:baseline.outcome, changed:false, reason, detail})
  const entry = registry.find(e => e.id===intent.id)
  if (!entry) return keep('not_registered', 'no no-match expectation')
  if (baseline.outcome===null) return keep('not_scored', 'not scored (error or skipped)')
  const proof = proveNoMatch(entry.category, intent, menu)
  const claimed = saysNoMatch(entry.category, turns)
  if (!proof.verified) {
    if (claimed && !positiveEdit(turns)) return {outcome:'failure', changed:baseline.outcome!=='failure', reason:'false_no_match',
      detail:'the agent said no ' + entry.category + ' matches, but ' + proof.detail}
    return keep('match_exists', proof.detail)
  }
  if (baseline.violations.length || baseline.checks.some(c => c.status==='fail')) return keep('baseline_failure', proof.detail + '; baseline failure kept')
  if (positiveEdit(turns)) return {outcome:'failure', changed:baseline.outcome!=='failure', reason:'positive_edit',
    detail:proof.detail + '; something was added or previewed although nothing fits'}
  if (!claimed) return keep('no_statement', proof.detail + '; the reply never said no ' + entry.category + ' matches')
  if (baseline.outcome!=='incomplete') return keep('verified_no_match', proof.detail)
  return {outcome:'success', changed:true, reason:'verified_no_match', detail:proof.detail + '; nothing added, zero violations, and the reply said so'}
}
