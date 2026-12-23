// Server feature switches (R29). Read from the server environment only, never from a request or the model.
//
//   TWIGGY_CHECKOUT=on  serve the four S2 checkout tools (preview_order, place_order, track_order, cancel_order)
//                       on /mcp and let Genie use them. Any other value or unset keeps S1 only (the default).
// Turning checkout on does not relax any order rule: place_order still needs an unexpired, single-use
// confirmation from preview_order bound to the cart and profile versions, totals above ₹2,000 or the budget
// need a reconfirmation, and the allergy and diet boundary is enforced again at preview and placement.
// It requires src/checkout-store/schema.sql to be applied to the database.
export type FeatureEnv = Readonly<Record<string, string | undefined>>
export const checkoutEnabled = (env:FeatureEnv) => env.TWIGGY_CHECKOUT === 'on'
