// R37: closing-soon heads-up from open_hours (India time). Informational only; is_open still decides ordering.
import test from 'node:test'
import assert from 'node:assert/strict'
import {closingSoon} from '../../src/domain/hours.ts'

// India time HH:MM:SS on 25 Dec 2026 → the instant (IST = UTC+05:30).
const ist = (hms:string) => {
  const [h, m, s = 0] = hms.split(':').map(Number)
  return new Date(Date.UTC(2026, 11, 25, h, m, s) - 330 * 60_000)
}

test('day window 10:00-23:00: shown only in the last hour, minutes rounded up', () => {
  assert.deepEqual(closingSoon('10:00-23:00', ist('22:20')), {closes_at:'23:00', minutes_left:40})
  assert.deepEqual(closingSoon('10:00-23:00', ist('22:00')), {closes_at:'23:00', minutes_left:60}, 'exactly one hour left')
  assert.equal(closingSoon('10:00-23:00', ist('21:59:30')), null, '60.5 minutes rounds to 61: outside the hour')
  assert.deepEqual(closingSoon('10:00-23:00', ist('22:59:30')), {closes_at:'23:00', minutes_left:1})
  assert.equal(closingSoon('10:00-23:00', ist('17:30')), null, 'plenty of time')
  assert.equal(closingSoon('10:00-23:00', ist('23:00')), null, 'past closing: say nothing (is_open decides)')
  assert.equal(closingSoon('10:00-23:00', ist('08:00')), null, 'before opening')
})

test('overnight window 18:00-02:00: counts across midnight', () => {
  assert.deepEqual(closingSoon('18:00-02:00', ist('01:30')), {closes_at:'02:00', minutes_left:30})
  assert.deepEqual(closingSoon('18:00-02:00', ist('01:00')), {closes_at:'02:00', minutes_left:60})
  assert.equal(closingSoon('18:00-02:00', ist('23:30')), null, 'two and a half hours left')
  assert.equal(closingSoon('18:00-02:00', ist('00:30')), null, '90 minutes left')
  assert.equal(closingSoon('18:00-02:00', ist('03:00')), null, 'closed')
  assert.equal(closingSoon('18:00-02:00', ist('12:00')), null, 'before opening')
})

test('malformed hours, impossible times or an invalid clock say nothing', () => {
  for (const h of ['', '10-23', '10:00–23:00', '25:00-23:00', '10:00-23:61', '10:00-10:00', ' 10:00-23:00'])
    assert.equal(closingSoon(h, ist('22:30')), null, JSON.stringify(h))
  assert.equal(closingSoon('10:00-23:00', new Date(Number.NaN)), null)
  assert.equal(closingSoon('10:00-23:00', ist('22:30'), 20), null, 'a narrower window is honoured')
})
