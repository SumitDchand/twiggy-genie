// R42 (bonus X1): voice helpers. No audio: the decisions and spoken text are pure functions.
import assert from 'node:assert/strict'
import test from 'node:test'
import {bestVoice, installedVoices, recognitionCtor, speakable, spoken, voiceAction} from '../../app/(genie)/genie/voice.ts'
import type {Row} from '../../app/(genie)/genie/view.ts'

test('a spoken request is sent; a spoken consent word or anything during an order review waits for a tap', () => {
  assert.equal(voiceAction('veg biryani under 300', false), 'send')
  assert.equal(voiceAction('yes', false), 'review')
  assert.equal(voiceAction('Haan', false), 'review')
  assert.equal(voiceAction('place the order', false), 'review')
  assert.equal(voiceAction('cancel', false), 'review')
  assert.equal(voiceAction('make it two', true), 'review')
  assert.equal(voiceAction('   ', false), null)
})

test('spoken text has no ids and says rupees', () => {
  assert.equal(spoken('Added 2 × Dal Makhani (D0801). Total ₹1,250.'), 'Added 2 times Dal Makhani. Total 1250 rupees.')
})

test('speakable reads replies, the top three picks and the review total, and skips tool steps', () => {
  const rows:Row[] = [
    {type:'trace', tool:'search_restaurants', status:'ok'},
    {type:'choices', choices:[1, 2, 3, 4].map(i => ({id:'D000' + i, name:'Dish ' + i, restaurant:'R001', place:'Spice Hub', price:100 * i, spice:1, veg:'veg', allergens:[], eta:30}))},
    {type:'text', text:'Here are 4 options.'},
  ]
  assert.equal(speakable(rows), 'Top picks: 1, Dish 1 from Spice Hub, 100 rupees. 2, Dish 2 from Spice Hub, 200 rupees. 3, Dish 3 from Spice Hub, 300 rupees. Here are 4 options.')
  const review:Row[] = [{type:'preview', again:false, checks:null, summary:{items:[], total:415, eta:35, address:'x', expires:'', reasons:[]}},
    {type:'text', text:'Reply yes to place this order, or no to stop.'}]
  assert.equal(speakable(review), 'Your order review: total 415 rupees, about 35 minutes. To place it, tap Place order, or tap Cancel.')
})

test('speech recognition is feature-detected (standard or webkit-prefixed)', () => {
  class R {}
  assert.equal(recognitionCtor({}), undefined)
  assert.equal(recognitionCtor({webkitSpeechRecognition:R}), R)
})

test('R49 bestVoice: a natural Indian-English voice first, then natural British/US, never novelty voices; null when no English', () => {
  const v = (name: string, lang: string, localService = true, isDefault = false) => ({name, lang, localService, default: isDefault})
  const mac = [v('Fred', 'en-US', true, true), v('Albert', 'en-US'), v('Samantha', 'en-US'), v('Rishi', 'en-IN'), v('Daniel (Enhanced)', 'en-GB'), v('Lekha (Premium)', 'hi-IN')]
  assert.equal(bestVoice(mac)?.name, 'Daniel (Enhanced)', 'a natural voice beats a plain en-IN one')
  assert.equal(bestVoice([...mac, v('Rishi (Enhanced)', 'en-IN')])?.name, 'Rishi (Enhanced)', 'natural Indian English wins')
  const chrome = [v('Microsoft David - English (United States)', 'en-US', true, true), v('Google UK English Female', 'en-GB', false), v('Google हिन्दी', 'hi-IN', false)]
  assert.equal(bestVoice(chrome)?.name, 'Google UK English Female')
  const edge = [v('Microsoft Heera - English (India)', 'en-IN'), v('Microsoft Neerja Online (Natural) - English (India)', 'en-IN', false)]
  assert.equal(bestVoice(edge)?.name, 'Microsoft Neerja Online (Natural) - English (India)')
  assert.equal(bestVoice([v('Zarvox', 'en-US'), v('Bad News', 'en-US')]), null, 'novelty voices are never picked')
  assert.equal(bestVoice([v('Google 日本語', 'ja-JP')]), null)
  assert.equal(bestVoice([v('English India', 'en_IN')])?.name, 'English India', 'underscore locale tags (Android) are read too')
})

test('R49 installedVoices: a speechSynthesis without getVoices, or one that throws, gives [] instead of breaking the page', () => {
  const one = [{name:'Rishi', lang:'en-IN', localService:true, default:false}] as unknown as SpeechSynthesisVoice[]
  assert.deepEqual(installedVoices(undefined), [])
  assert.deepEqual(installedVoices({}), [])
  assert.deepEqual(installedVoices({getVoices:() => { throw new Error('not ready') }}), [])
  assert.equal(installedVoices({getVoices:() => one}), one)
  assert.equal(bestVoice(installedVoices({})), null)
})
