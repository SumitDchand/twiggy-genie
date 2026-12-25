// R42 (bonus X4): weather-aware starting cuisine. A fake fetch stands in for Open-Meteo: no network.
import assert from 'node:assert/strict'
import test from 'node:test'
import {classify, openMeteo, weatherCuisine, CITY_POINTS} from '../../src/agent/weather.ts'
import {mealFor} from '../../src/agent/genie.ts'

const ist = (h:number) => Date.UTC(2026, 11, 25, h, 0) - 330 * 60000 // h:00 India time

test('classify: rain wins, then cold, then heat', () => {
  assert.equal(classify(28, 61, 0), 'rain')
  assert.equal(classify(28, 0, 0.5), 'rain')
  assert.equal(classify(14, 0, 0), 'cold')
  assert.equal(classify(38, 1, 0), 'hot')
  assert.equal(classify(26, 2, 0), 'pleasant')
})

test('weather changes the starting cuisine only for lunch, snacks and dinner', () => {
  assert.equal(weatherCuisine('rain', 'dinner'), 'Street Food')
  assert.equal(weatherCuisine('cold', 'lunch'), 'North Indian')
  assert.equal(weatherCuisine('hot', 'an evening snack'), 'Desserts')
  assert.equal(weatherCuisine('hot', 'dinner'), 'Healthy')
  assert.equal(weatherCuisine('rain', 'breakfast'), undefined)
  assert.equal(weatherCuisine('pleasant', 'dinner'), undefined)
})

test('mealFor: rain at dinner in Mumbai → Street Food with a reason; a named meal or pleasant weather keeps time of day', () => {
  const rain = {city:'Mumbai', kind:'rain' as const, tempC:27}
  assert.deepEqual(mealFor(ist(20), 'what should i eat', rain), {meal:'dinner', cuisine:'Street Food', named:false, because:'it’s raining in Mumbai'})
  assert.equal(mealFor(ist(20), 'what should i eat for breakfast', rain).cuisine, 'South Indian')
  assert.equal(mealFor(ist(20), 'what should i eat', {city:'Pune', kind:'pleasant', tempC:24}).cuisine, 'Biryani')
  assert.equal(mealFor(ist(20), 'what should i eat').because, undefined)
  // Cold at lunch already means North Indian: no weather reason is claimed when it changes nothing.
  assert.equal(mealFor(ist(13), 'what should i eat', {city:'Delhi', kind:'cold', tempC:12}).because, undefined)
})

test('openMeteo sends only city coordinates, caches for 20 minutes and falls back to null on errors', async () => {
  const urls:string[] = []
  let clock = 0
  const ok = (async (url:string) => { urls.push(url); return new Response(JSON.stringify({current:{temperature_2m:31.6, precipitation:1.2, weather_code:63}})) }) as unknown as typeof fetch
  const source = openMeteo(ok, {now:() => clock})
  assert.deepEqual(await source('Mumbai'), {city:'Mumbai', kind:'rain', tempC:32})
  assert.match(urls[0], /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=19\.08&longitude=72\.88&current=/)
  await source('Mumbai'); clock += 19 * 60000; await source('Mumbai')
  assert.equal(urls.length, 1, 'cached within 20 minutes')
  clock += 2 * 60000; await source('Mumbai')
  assert.equal(urls.length, 2, 'refreshed after 20 minutes')
  assert.equal(await source('Atlantis'), null, 'unknown city: no request')
  assert.equal(urls.length, 2)
  const broken = openMeteo((async () => new Response('{"current":{"temperature_2m":"hot"}}')) as unknown as typeof fetch)
  assert.equal(await broken('Delhi'), null)
  const down = openMeteo((async () => { throw Error('offline') }) as unknown as typeof fetch)
  assert.equal(await down('Delhi'), null)
  assert.equal(Object.keys(CITY_POINTS).length, 6)
})
