import { istDayBounds, istDayEnd, istDayKey, istDayStart, istMonthBounds, istMonthLabel, istReportRange, istTimeLabel, istWeekStart, legacyUtcEdgeToIst } from '../utils/istDay.js'

describe('India business days', () => {
  it('starts a day at midnight IST, which is 18:30 UTC the day before', () => {
    expect(istDayStart('2026-12-09').toISOString()).toBe('2026-12-08T18:30:00.000Z')
  })

  it('ends a day at 23:59:59.999 IST', () => {
    expect(istDayEnd('2026-12-09').toISOString()).toBe('2026-12-09T18:29:59.999Z')
  })

  it('gives the IST date for an instant just after IST midnight', () => {
    // 01:00 IST on 9 December is still 8 December in UTC.
    const oneAmIst = new Date('2026-12-09T01:00:00+05:30')
    expect(istDayKey(oneAmIst)).toBe('2026-12-09')
    expect(oneAmIst.toISOString().slice(0, 10)).toBe('2026-12-08')
  })

  it('bounds the IST day that contains an instant', () => {
    const { start, end } = istDayBounds('2026-12-09T01:00:00+05:30')
    expect(start.toISOString()).toBe('2026-12-08T18:30:00.000Z')
    expect(end.toISOString()).toBe('2026-12-09T18:29:59.999Z')
  })

  it('formats the clock time in India', () => {
    expect(istTimeLabel('2026-12-09T18:30:00Z')).toBe('00:00:00')
  })
})

describe('India month and week bounds', () => {
  it('ends a month on its last IST day, including leap years', () => {
    const { start, end } = istMonthBounds('2028-02')
    expect(start.toISOString()).toBe('2028-01-31T18:30:00.000Z')
    expect(end.toISOString()).toBe('2028-02-29T18:29:59.999Z')
  })

  it('starts the week on the IST Monday, also when the UTC day is still Sunday', () => {
    // Sunday 00:30 IST is still Saturday in UTC; the week is the one from Monday 7 December.
    expect(istWeekStart('2026-12-13T00:30:00+05:30').toISOString()).toBe('2026-12-06T18:30:00.000Z')
  })
})

describe('report ranges', () => {
  const now = new Date('2026-12-09T01:00:00+05:30')

  it('today is the IST day, not the UTC day', () => {
    const { start, end, rangeLabel } = istReportRange('today', undefined, undefined, now)
    expect(start.toISOString()).toBe('2026-12-08T18:30:00.000Z')
    expect(end.toISOString()).toBe('2026-12-09T18:29:59.999Z')
    expect(rangeLabel).toBe('Today (09/12/2026)')
  })

  it('caps a custom range at one year after its start', () => {
    const { start, end } = istReportRange('custom', '2020-01-01', '2030-01-01', now)
    expect(end.getTime() - start.getTime()).toBeLessThan(366 * 24 * 60 * 60 * 1000)
    expect(istDayKey(end)).toBe('2020-12-31')
  })

  it('keeps a custom range that is under a year unchanged', () => {
    const { end } = istReportRange('custom', '2026-01-01', '2026-03-31', now)
    expect(istDayKey(end)).toBe('2026-03-31')
  })

  it('custom range falls back to today for a missing or invalid date', () => {
    const { start } = istReportRange('custom', 'not-a-date', undefined, now)
    expect(istDayKey(start)).toBe('2026-12-09')
  })
})

describe('IST month title', () => {
  it('names the India month even when UTC is still the month before', () => {
    // 1 December 00:00 IST is 30 November 18:30 UTC.
    expect(istMonthLabel(istDayStart('2026-12-01'))).toBe('December 2026')
  })
})

describe('handover day window', () => {
  it('a handover to 9 December ends at IST midnight of 10 December minus 1 ms, and covers 00:00-05:29 IST of 9 December', () => {
    const end = istDayEnd('2026-12-09')
    // 00:10 IST on 9 December is inside the handover; 00:10 IST on 10 December is not.
    expect(new Date('2026-12-09T00:10:00+05:30').getTime() <= end.getTime()).toBe(true)
    expect(new Date('2026-12-10T00:10:00+05:30').getTime() <= end.getTime()).toBe(false)
  })
})

describe('legacy UTC handover dates', () => {
  it('moves a UTC end-of-day value to the India end of the same day', () => {
    expect(legacyUtcEdgeToIst(new Date('2026-12-09T23:59:59.999Z'), 'end')).toEqual(istDayEnd('2026-12-09'))
  })

  it('moves a UTC start-of-day value to the India start of the same day', () => {
    expect(legacyUtcEdgeToIst(new Date('2026-12-09T00:00:00.000Z'), 'start')).toEqual(istDayStart('2026-12-09'))
  })

  it('leaves values that are not UTC day edges alone, so running the fix twice is safe', () => {
    expect(legacyUtcEdgeToIst(new Date('2026-12-09T10:00:00Z'), 'end')).toBeNull()
    expect(legacyUtcEdgeToIst(istDayEnd('2026-12-09'), 'end')).toBeNull()
    expect(legacyUtcEdgeToIst(undefined, 'end')).toBeNull()
  })
})
