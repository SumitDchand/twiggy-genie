/** ETA model (README: prep + travel). Constants and formula: types.ts §6 / ETA_MODEL. */
import { ETA_MODEL } from "./types.ts";
import type { DeliveryAddress, Restaurant } from "./types.ts";

const rad = (deg: number) => (deg * Math.PI) / 180;

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * ETA_MODEL.EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export function travelMinutes(distanceKm: number): number {
  return Math.ceil((distanceKm * ETA_MODEL.ROAD_FACTOR * 60) / ETA_MODEL.SPEED_KMPH);
}

export const round2 = (x: number) => Math.round(x * 100) / 100;

export function routeTo(address: DeliveryAddress | null, r: Restaurant): { distance_km: number; travel_minutes: number } | null {
  if (!address) return null;
  const km = haversineKm(address, r);
  return { distance_km: round2(km), travel_minutes: travelMinutes(km) };
}

/** Mean lat/lng of the city's seed restaurants; null if none (unserved). */
export function cityCentroid(restaurants: readonly Restaurant[], city: string): DeliveryAddress | null {
  const rs = restaurants.filter((r) => r.city === city);
  if (rs.length === 0) return null;
  return {
    lat: rs.reduce((s, r) => s + r.lat, 0) / rs.length,
    lng: rs.reduce((s, r) => s + r.lng, 0) / rs.length,
    label: `${city} city centre (estimated)`,
    source: "city_centroid",
  };
}
