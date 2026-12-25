// R43 (bonus X3): the host's group-link helpers in Genie's Invite box (app/(genie)/group/link.ts).
import assert from 'node:assert/strict'
import test from 'node:test'
import {closesIn, friendLines, LINK_MINUTES, readLink} from '../../app/(genie)/group/link.ts'
import {GROUP_MINUTES} from '../../src/domain/group.ts'

const token = 'A'.repeat(43)

test('a stored link is read from JSON or from the pre-R43 plain URL; anything else is ignored', () => {
  assert.deepEqual(readLink(JSON.stringify({url:'https://x.test/group#' + token, expiresAt:'2026-12-25T10:00:00.000Z'})),
    {url:'https://x.test/group#' + token, token, expiresAt:'2026-12-25T10:00:00.000Z'})
  assert.deepEqual(readLink('https://x.test/group#' + token), {url:'https://x.test/group#' + token, token, expiresAt:null})
  for (const bad of [null, '', 'https://x.test/group#short', '{"url":5}', '{"url":"https://x.test/group"}', 'null', '[1]'])
    assert.equal(readLink(bad), null, String(bad))
})

test('the countdown reads in minutes, then hours and minutes', () => {
  const at = Date.UTC(2026, 11, 25, 7, 0), iso = (m:number) => new Date(at + m * 60_000).toISOString()
  assert.equal(closesIn(iso(42), at), 'Closes in 42 min')
  assert.equal(closesIn(iso(0.2), at), 'Closes in 1 min')
  assert.equal(closesIn(iso(60), at), 'Closes in 1 h')
  assert.equal(closesIn(iso(125), at), 'Closes in 2 h 5 min')
  assert.equal(closesIn(iso(0), at), 'Closing now')
  assert.equal(closesIn(iso(-3), at), 'Closing now')
  assert.equal(closesIn('not a date', at), 'Closing now')
})

test('the feed lists only lines friends added, and the page offers exactly the spans the server accepts', () => {
  assert.deepEqual(friendLines([{name:'Rava Upma', by:['Asha']}, {name:'Idli', by:[]}, {name:'Dosa', by:['Asha', 'Ravi']}]),
    ['Asha added Rava Upma', 'Asha, Ravi added Dosa'])
  assert.deepEqual([...LINK_MINUTES], [...GROUP_MINUTES])
})
