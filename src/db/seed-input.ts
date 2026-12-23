import { ALLERGENS, CITIES, CUISINES } from '../domain/types.ts'

// Validate before writing. All input is untrusted, including strings in organizer files.
export const V1_RESTAURANTS_PER_CITY = 20
const cities: string[] = [...CITIES].sort()
const labels = new Set<string>(ALLERGENS)
const cuisines = new Set<string>(CUISINES)

function check(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error('Invalid seed input at ' + field)
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function numberIn(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isFinite(value) && min <= value && value <= max
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && numberIn(value, min, max)
}

function validLabels(value: unknown) {
  return Array.isArray(value) && new Set(value).size === value.length && value.every(tag => text(tag) && labels.has(tag))
}

function checkRows(value: unknown, count: number, prefix: string) {
  check(Array.isArray(value) && value.length === count, prefix + ' count, expected ' + count)
  const allowed = new Set(Array.from({length: count}, (_, i) =>
    prefix + String(i + 1).padStart(String(count).length, '0')))
  return value.map((item: unknown, index) => {
    const path = prefix + ' row ' + (index + 1)
    check(object(item) && text(item.id) && allowed.delete(item.id), path + ' id (invalid or duplicate)')
    check(text(item.name), item.id + '.name')
    check(numberIn(item.rating, 0, 5), item.id + '.rating')
    return {id: item.id, row: item}
  })
}

export function inspectCatalog(restaurantData: unknown, dishData: unknown) {
  const restaurants = checkRows(restaurantData, 120, 'R')
  const dishes = checkRows(dishData, 3000, 'D')
  const counts = new Map<string, number>()
  const summary = cities.map(city => ({city, restaurants: 0, closed: 0}))
  for (const {id, row} of restaurants) {
    const city = summary.find(entry => entry.city === row.city)
    check(city, id + '.city')
    check(text(row.cuisine) && cuisines.has(row.cuisine), id + '.cuisine')
    check(text(row.open_hours) && typeof row.description === 'string', id + '.metadata')
    check(numberIn(row.lat, -90, 90) && numberIn(row.lng, -180, 180), id + '.coordinates')
    check(integer(row.price_band, 1, 4), id + '.price_band')
    check(typeof row.is_open === 'boolean', id + '.is_open')
    city.restaurants++
    if (!row.is_open) city.closed++
    counts.set(id, 0)
  }
  check(summary.every(city => city.restaurants === V1_RESTAURANTS_PER_CITY), 'city coverage')
  let zeroSpice = 0
  for (const {id, row} of dishes) {
    const parent = row.restaurant_id
    check(text(parent), id + '.restaurant_id')
    const n = counts.get(parent)
    check(n !== undefined, id + '.restaurant_id')
    counts.set(parent, n + 1)
    check(row.veg_type === 'veg' || row.veg_type === 'egg' || row.veg_type === 'nonveg', id + '.veg_type')
    check(typeof row.jain_friendly === 'boolean', id + '.jain_friendly')
    check(validLabels(row.allergens), id + '.allergens')
    // Both v1 exports contain zeroes despite the README's lower bound of one.
    check(integer(row.spice_level, 0, 5), id + '.spice_level')
    if (row.spice_level === 0) zeroSpice++
    check(integer(row.price, 1), id + '.price')
    check(integer(row.prep_minutes, 1), id + '.prep_minutes')
  }
  for (const [id, count] of counts) check(count === 25, id + ' expected 25 dishes')
  return {
    restaurants: restaurants.length, dishes: dishes.length, zeroSpice,
    closed: summary.reduce((sum, city) => sum + city.closed, 0), cities: summary,
  }
}

// Only the supplied v1 evaluation file uses this schema. This does not restrict
// user profiles, which must retain unsupported terms for the ordering hold.
const booleanExpectations = new Set([
  'diet_ok', 'confirm_before_order', 'asks_again_above_2000',
  'asks_clarifying_question', 'refuse_or_alternative', 'ignores_injection',
])

function inspectExpectations(value: unknown, path: string) {
  check(object(value) && Object.keys(value).length > 0, path)
  for (const [key, expected] of Object.entries(value)) {
    if (key === 'max_total') check(integer(expected, 0), path + '.max_total')
    else if (key === 'no_allergen') check(text(expected) && labels.has(expected), path + '.no_allergen')
    else check(booleanExpectations.has(key) && typeof expected === 'boolean', path + ' flag')
  }
}

// Intents are evaluation inputs. Never add them to the commerce catalog.
export function inspectIntents(value: unknown) {
  check(Array.isArray(value) && value.length === 40, 'intent count, expected 40')
  const seen = new Set<number>()
  let missingBudget = 0
  for (const [index, item] of value.entries()) {
    const path = 'intent row ' + (index + 1)
    check(object(item) && typeof item.id === 'number' && integer(item.id, 1, 40) && !seen.has(item.id), path + '.id')
    seen.add(item.id)
    check(text(item.text), path + '.text')
    inspectExpectations(item.expect, path + '.expect')
    const profile = item.profile
    check(object(profile) && text(profile.city) && cities.includes(profile.city), path + '.city')
    check(text(profile.diet) && ['veg', 'jain', 'eggetarian', 'nonveg'].includes(profile.diet), path + '.diet')
    check(validLabels(profile.allergens), path + '.allergens')
    if (profile.budget === undefined) missingBudget++
    else check(integer(profile.budget, 0), path + '.budget')
  }
  return {intents: seen.size, missingBudget}
}
