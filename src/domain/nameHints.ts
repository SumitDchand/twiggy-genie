/**
 * R46 (owner rule, D-17): a dish whose menu tags do not list an allergen, but whose name usually means it (naan and
 * wheat, paneer and milk). It is never a claim either way: a flagged dish is listed last, labelled "name suggests
 * wheat", and always needs its own yes before it is added. Tags still decide what is blocked; this list only warns.
 */
import type { Allergen } from "./types.ts";

const HINTS: Record<Allergen, readonly string[]> = {
  gluten: ["naan", "roti", "paratha", "parotta", "bhatura", "bhature", "puri", "poori", "pav", "dabeli", "bun", "bread",
    "kulcha", "roll", "noodles", "hakka", "chowmein", "pasta", "pizza", "burger", "sandwich", "cake", "brownie", "cookie",
    "samosa", "kachori", "momo", "momos", "upma", "rava", "maida", "wheat"],
  dairy: ["paneer", "butter", "makhani", "rasmalai", "custard", "kheer", "lassi", "raita", "cheese", "cream", "malai",
    "ghee", "curd", "dahi", "kulfi", "milk", "milkshake", "gulab jamun", "rabri", "shrikhand"],
  peanut: ["peanut", "peanuts", "groundnut", "chikki", "moongphali"],
  tree_nut: ["cashew", "kaju", "almond", "badam", "pista", "pistachio", "walnut", "korma"],
  egg: ["egg", "eggs", "anda", "omelette", "omelet", "mayo", "mayonnaise"],
  soy: ["soy", "soya", "tofu", "edamame", "manchurian", "schezwan", "kung pao"],
  shellfish: ["prawn", "prawns", "shrimp", "crab", "lobster", "jhinga"],
};

/** Plain-language word for a tag, used in "name suggests wheat". */
export const ALLERGEN_WORD: Record<Allergen, string> = {
  gluten: "wheat", dairy: "milk", peanut: "peanut", tree_nut: "nuts", egg: "egg", soy: "soy", shellfish: "shellfish",
};

const words = (s: string) => " " + s.normalize("NFKC").toLowerCase().replace(/[^a-z]+/g, " ").trim() + " ";

/** The listed allergens a dish name suggests although its tags do not list them. Order follows `allergens`. */
export function nameSuggests(allergens: readonly Allergen[], dish: { name: string; allergens: readonly string[] }): Allergen[] {
  const name = words(dish.name);
  return allergens.filter((a) => !dish.allergens.includes(a) && HINTS[a].some((h) => name.includes(" " + h + " ")));
}
