import {cityCentroid} from '../domain/eta.ts'
import {V1_RESTAURANTS_PER_CITY} from '../db/seed-input.ts'
import type {CommerceReads} from '../domain/types.ts'

// Neither the eval input nor the web address label supplies verified coordinates.
export async function estimatedAddress(catalog:Pick<CommerceReads,'listRestaurants'>,city:string) {
  const rows=await catalog.listRestaurants({city})
  if (rows.length!==V1_RESTAURANTS_PER_CITY || new Set(rows.map(r=>r.id)).size!==rows.length ||
      rows.some(r=>r.city!==city || !Number.isFinite(r.lat) || Math.abs(r.lat)>90 ||
        !Number.isFinite(r.lng) || Math.abs(r.lng)>180)) throw Error('Invalid v1 city coverage')
  const point=cityCentroid(rows,city)
  if (!point) throw Error('Missing city centroid')
  return point
}
