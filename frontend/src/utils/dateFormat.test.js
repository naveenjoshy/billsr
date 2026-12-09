import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { istDayEnd, istDayKey, istDayStart } from './dateFormat.js'

describe('IST day keys', () => {
  it('gives the India day, not the UTC day, just after IST midnight', () => {
    // 00:30 IST on 9 December is still 8 December in UTC.
    assert.equal(istDayKey(new Date('2026-12-09T00:30:00+05:30')), '2026-12-09')
  })

  it('bounds an IST day from its first to its last millisecond', () => {
    assert.equal(istDayStart('2026-12-09').toISOString(), '2026-12-08T18:30:00.000Z')
    assert.equal(istDayEnd('2026-12-09').toISOString(), '2026-12-09T18:29:59.000Z')
  })

  it('moves a handover end to the next IST day, so the next handover starts on the following day', () => {
    // A handover to 9 December is stored as its last millisecond in IST; the next "from" date must be 10 December.
    const lastHandover = istDayEnd('2026-12-09').getTime()
    assert.equal(istDayKey(lastHandover + 24 * 60 * 60 * 1000 - 1), '2026-12-10')
  })

  it('gives an empty key for an invalid date instead of throwing', () => {
    assert.equal(istDayKey('not a date'), '')
  })
})
