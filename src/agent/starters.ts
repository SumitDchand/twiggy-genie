/**
 * R39: the Genie page's first suggestion chip is a dish the signed-in user can actually order.
 *
 * The catalogue is uneven: biryani exists only in Hyderabad, Chennai and Mumbai (Bengaluru's one "Biryani" restaurant
 * is a dessert shop), so a fixed "Veg biryani under ₹300" chip failed for everyone else. On the read-only sync that
 * opens the page, this asks the user's own search_restaurants (their city, diet and allergen rules apply) for each
 * candidate in turn and offers the first that has a matching vegetarian dish under ₹300 on an open menu.
 *
 * - Only dishes whose own name contains the words count (a restaurant called "Biryani Express" is not biryani).
 * - The labels form a closed list (STARTER_PROMPTS); the browser shows only labels from it.
 * - A failed or empty search simply skips the candidate. If none fits (for example ordering is paused for a saved
 *   allergy), the food chip is left out and the other starters remain.
 */
import type {Tools} from './contract.ts'

export const FOOD_STARTERS = [
  {label: 'Veg biryani under ₹300', query: 'biryani'},
  {label: 'Pav bhaji under ₹300', query: 'pav bhaji'},
  {label: 'Dosa under ₹300', query: 'dosa'},
  {label: 'Veg fried rice under ₹300', query: 'fried rice'},
] as const
export const OTHER_STARTERS = ['Something mild for lunch', 'Paneer dishes, kam teekha', 'Show my cart'] as const
/** Every label the browser may show as a starter chip (the done frame is checked against this list). */
export const STARTER_PROMPTS: readonly string[] = [...FOOD_STARTERS.map(s => s.label), ...OTHER_STARTERS]

type Found = {restaurants?: {is_open?: unknown, top_dishes?: {name?: unknown, allowed?: unknown}[]}[]}

export async function starterChips(tools: Tools): Promise<string[]> {
  for (const {label, query} of FOOD_STARTERS) {
    const result = await tools.call('search_restaurants', {query, veg_only: true, max_price: 300}).catch(() => null)
    if (!result || result.isError) continue
    const words = query.split(' ')
    const hit = ((result.data as Found)?.restaurants ?? []).some(r => r.is_open === true && (r.top_dishes ?? []).some(d =>
      d.allowed === true && typeof d.name === 'string' && words.every(w => (d.name as string).toLowerCase().includes(w))))
    if (hit) return [label, ...OTHER_STARTERS]
  }
  return [...OTHER_STARTERS]
}
