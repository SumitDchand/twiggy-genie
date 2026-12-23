import { readFileSync } from 'node:fs'
import { inspectCatalog, inspectIntents } from '../src/db/seed-input.ts'

function read(file: string): unknown {
  return JSON.parse(readFileSync(new URL('../twiggy_genie_v1/' + file, import.meta.url), 'utf8'))
}

const catalog = inspectCatalog(read('restaurants.json'), read('dishes.json'))
const evaluation = inspectIntents(read('intents.json'))
console.log(JSON.stringify({mode: 'offline-input-check', catalog, evaluation}, null, 2))
