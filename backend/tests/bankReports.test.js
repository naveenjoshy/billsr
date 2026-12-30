import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { listAvailableMonths } from '../controllers/bank.reports.controller.js'
import { Transaction } from '../models/Transaction.js'

describe('listAvailableMonths cache', () => {
  afterEach(() => jest.restoreAllMocks())

  it('reads the bank history once and reuses the month list for a few minutes', async () => {
    const aggregate = jest.spyOn(Transaction, 'aggregate').mockResolvedValue([{ _id: '2026-11' }, { _id: '2026-10' }])
    jest.spyOn(Transaction, 'exists').mockResolvedValue(null)
    const bankA = new mongoose.Types.ObjectId()
    const bankB = new mongoose.Types.ObjectId()
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000)

    const first = await listAvailableMonths(bankA)
    assert.deepEqual(first.map((m) => m.value), ['2026-11', '2026-10'])
    await listAvailableMonths(bankA)
    assert.equal(aggregate.mock.calls.length, 1)

    // Another bank has its own list.
    await listAvailableMonths(bankB)
    assert.equal(aggregate.mock.calls.length, 2)

    // After five minutes the list is read again.
    now.mockReturnValue(1_000_000 + 5 * 60 * 1000)
    await listAvailableMonths(bankA)
    assert.equal(aggregate.mock.calls.length, 3)
  })
})
