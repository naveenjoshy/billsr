import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY, istDayEnd, istDayKey, istDayStart } from './dateFormat.js'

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

describe('displayed dates', () => {
  // 00:30 IST on 9 December, which is 8 December in UTC.
  const value = new Date('2026-12-08T19:00:00Z')

  it('shows the India day by default, whatever the device zone', () => {
    assert.equal(formatDateDDMMYYYY(value), '09/12/2026')
    assert.match(formatDateTimeDDMMYYYY(value), /^09\/12\/2026, /)
  })

  it('keeps the UTC day when a caller asks for it', () => {
    assert.equal(formatDateDDMMYYYY(value, { utc: true }), '08/12/2026')
  })
})
