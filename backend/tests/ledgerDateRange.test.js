import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import { buildTransactionFilter } from '../controllers/bank.transactions.controller.js'

describe('bank ledger date range', () => {
  afterEach(() => jest.useRealTimers())

  it('uses the calendar week and month in India, not the last 7 or 30 days', async () => {
    // Wednesday 2 December 2026, 10:00 in India.
    jest.useFakeTimers({ now: new Date('2026-12-02T10:00:00+05:30') })
    const startOf = async (dateRange) => (await buildTransactionFilter({ _id: 'b' }, { dateRange })).collect_date.$gte.toISOString()

    assert.equal(await startOf('month'), new Date('2026-12-01T00:00:00+05:30').toISOString())
    assert.equal(await startOf('week'), new Date('2026-11-30T00:00:00+05:30').toISOString())
  })
})
