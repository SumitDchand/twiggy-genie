/**
 * R37: "closing soon" from a restaurant's open_hours, for the checkout review.
 *
 * open_hours is "HH:MM-HH:MM" in India time (the catalogue uses "10:00-23:00" and "18:00-02:00"; a close at or before
 * the open time means the window runs past midnight). India has no daylight saving: IST is always UTC+05:30.
 *
 * Informational only. Whether a restaurant takes orders is still decided by is_open (the brief's rule), so this never
 * blocks a preview or an order, and it says nothing when the hours are malformed or the clock is outside the window.
 */
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MIN = 1440;
export const CLOSING_SOON_MINUTES = 60;

const clock = (h: string, m: string) => {
  const hours = Number(h), minutes = Number(m);
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
};

export interface ClosingSoon { closes_at: string; minutes_left: number }

/** The closing time and whole minutes left (rounded up), only when the restaurant closes within `within` minutes. */
export function closingSoon(openHours: string, now: Date, within: number = CLOSING_SOON_MINUTES): ClosingSoon | null {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours);
  if (!m || !Number.isFinite(now.getTime())) return null;
  const open = clock(m[1], m[2]), close = clock(m[3], m[4]);
  if (open === null || close === null || open === close) return null;
  const ms = (((now.getTime() + IST_OFFSET_MS) % 86_400_000) + 86_400_000) % 86_400_000;
  const t = ms / 60_000; // minutes since midnight, India time
  let left: number;
  if (close > open) {
    if (t < open || t >= close) return null;
    left = close - t;
  } else {
    // Overnight window, e.g. 18:00-02:00: open from `open` to midnight, then until `close`.
    if (t >= open) left = close + DAY_MIN - t;
    else if (t < close) left = close - t;
    else return null;
  }
  const minutes = Math.ceil(left);
  return minutes >= 1 && minutes <= within ? { closes_at: m[3] + ":" + m[4], minutes_left: minutes } : null;
}
