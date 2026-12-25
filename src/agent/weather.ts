/**
 * R42 (bonus X4): current weather for the user's delivery city, used only to pick a starting cuisine for open
 * suggestions ("what should I eat?"). Source: Open-Meteo's free forecast API (no key; https://open-meteo.com).
 *
 * Only the city's fixed public coordinates are sent (never an address, a name or anything about the user). Results
 * are cached per city for 20 minutes; a failure, a slow answer (over 1.5 s) or an unexpected shape gives null and the
 * suggestion falls back to time of day. Weather never relaxes a limit: diet, allergen, price and time checks all
 * still apply to every dish.
 */
export type WeatherKind = 'rain' | 'cold' | 'hot' | 'pleasant'
export type Weather = {city: string, kind: WeatherKind, tempC: number}
export type WeatherSource = (city: string, signal?: AbortSignal) => Promise<Weather | null>

/** City centres (public coordinates) of the six cities in the dataset. */
export const CITY_POINTS: Readonly<Record<string, readonly [number, number]>> = {
  Bengaluru: [12.97, 77.59], Chennai: [13.08, 80.27], Delhi: [28.61, 77.21],
  Hyderabad: [17.39, 78.49], Mumbai: [19.08, 72.88], Pune: [18.52, 73.86],
}

// WMO weather codes for drizzle, rain, showers and thunderstorms.
const WET = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99])

export function classify(tempC: number, code: number, precipitationMm: number): WeatherKind {
  if (precipitationMm >= 0.2 || WET.has(code)) return 'rain'
  if (tempC <= 16) return 'cold'
  if (tempC >= 34) return 'hot'
  return 'pleasant'
}

export function openMeteo(fetcher: typeof fetch, o: {now?: () => number, ttlMs?: number, timeoutMs?: number} = {}): WeatherSource {
  const now = o.now ?? Date.now
  const ttl = o.ttlMs ?? 20 * 60_000
  const cache = new Map<string, {at: number, value: Weather | null}>()
  return async (city, signal) => {
    const point = CITY_POINTS[city]
    if (!point) return null
    const hit = cache.get(city)
    // A failure is remembered for 5 minutes, so a slow service is not asked on every message.
    if (hit && now() - hit.at < (hit.value ? ttl : 5 * 60_000)) return hit.value
    let value: Weather | null = null
    try {
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + point[0] + '&longitude=' + point[1] +
        '&current=temperature_2m,precipitation,weather_code&timezone=Asia%2FKolkata'
      const timeout = AbortSignal.timeout(o.timeoutMs ?? 1500)
      const res = await fetcher(url, {signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: {accept: 'application/json'}})
      if (res.ok) {
        const current = ((await res.json()) as {current?: Record<string, unknown>}).current
        const t = current?.temperature_2m, p = current?.precipitation, c = current?.weather_code
        if (typeof t === 'number' && Number.isFinite(t) && typeof p === 'number' && typeof c === 'number')
          value = {city, kind: classify(t, c, p), tempC: Math.round(t)}
      }
    } catch { value = null }
    cache.set(city, {at: now(), value})
    return value
  }
}

/** The starting cuisine weather suggests for a meal, or undefined to keep the time-of-day choice. */
export function weatherCuisine(kind: WeatherKind, meal: string): string | undefined {
  if (meal === 'breakfast' || meal === 'a late-night treat') return undefined
  if (kind === 'rain') return 'Street Food'
  if (kind === 'cold') return 'North Indian'
  if (kind === 'hot') return meal === 'an evening snack' ? 'Desserts' : 'Healthy'
  return undefined
}

export function weatherReason(w: Weather): string {
  return w.kind === 'rain' ? 'it’s raining in ' + w.city : w.kind === 'cold' ? 'it’s cold in ' + w.city + ' (' + w.tempC + '°C)' :
    w.kind === 'hot' ? 'it’s hot in ' + w.city + ' (' + w.tempC + '°C)' : 'it’s pleasant in ' + w.city
}
