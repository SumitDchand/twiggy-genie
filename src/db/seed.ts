import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import type { Dish, Restaurant } from '../domain/types.ts'
import { inspectCatalog } from './seed-input.ts'
import { inTransaction, type Connections, type Query } from './transaction.ts'

export function readCatalog() {
  const read = (file:string) => JSON.parse(readFileSync(new URL('../../twiggy_genie_v1/' + file + '.json',import.meta.url),'utf8'))
  const restaurants:Restaurant[] = read('restaurants')
  const dishes:Dish[] = read('dishes')
  const report = inspectCatalog(restaurants,dishes)
  return {restaurants,dishes,report}
}

export async function bootstrap(db:Query, restaurants:Restaurant[], dishes:Dish[]) {
  await db.query(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'))
  await db.query(`
    INSERT INTO tg_restaurants (id, data)
    SELECT row_data->>'id', row_data FROM jsonb_array_elements($1::jsonb) AS row_data
    ON CONFLICT (id) DO NOTHING`,[JSON.stringify(restaurants)])
  await db.query(`
    INSERT INTO tg_dishes (id, restaurant_id, data)
    SELECT row_data->>'id', row_data->>'restaurant_id', row_data FROM jsonb_array_elements($1::jsonb) AS row_data
    ON CONFLICT (id) DO NOTHING`,[JSON.stringify(dishes)])
  // Refuse silent drift or extra rows. Never overwrite an active catalog to make a test pass.
  for (const [table, expected] of [['tg_restaurants',restaurants],['tg_dishes',dishes]] as const) {
    const {rows} = await db.query('SELECT data FROM ' + table + ' ORDER BY id')
    const sorted = [...expected].sort((a,b)=>a.id.localeCompare(b.id))
    if (!isDeepStrictEqual(rows.map(r=>r.data), sorted)) throw new Error('Catalog mismatch in ' + table)
  }
}

export async function seed(pool:Connections) {
  const {restaurants,dishes,report} = readCatalog()
  await inTransaction(pool, db => bootstrap(db,restaurants,dishes))
  return report
}
