import { jest, describe, it, expect, afterEach } from '@jest/globals'
import mongoose from 'mongoose'
import { DAY_MS, netCashByAgent } from '../controllers/bank.common.js'
import { Transaction } from '../models/Transaction.js'

describe('netCashByAgent', () => {
  afterEach(() => jest.restoreAllMocks())

  it('maps database sums to each agent and gives zero to agents with no cash', async () => {
    const a1 = new mongoose.Types.ObjectId()
    const a2 = new mongoose.Types.ObjectId()
    const now = Date.UTC(2026, 11, 9)
    const oldest = now - 2000
    jest.spyOn(Transaction, 'aggregate').mockResolvedValue([
      { _id: a1, rawHeld: 70, oldest: new Date(oldest) },
    ])

    const net = await netCashByAgent(new mongoose.Types.ObjectId(), [{ _id: a1 }, { _id: a2 }], now)

    expect(net.get(String(a1))).toEqual({ rawHeld: 70, oldestMs: oldest })
    expect(net.get(String(a2))).toEqual({ rawHeld: 0, oldestMs: Infinity })
  })

  it('gives each agent its own holding window in the query', async () => {
    const a1 = new mongoose.Types.ObjectId()
    const a2 = new mongoose.Types.ObjectId()
    const now = Date.UTC(2026, 11, 9)
    const aggregate = jest.spyOn(Transaction, 'aggregate').mockResolvedValue([])

    await netCashByAgent(new mongoose.Types.ObjectId(), [
      { _id: a1, cash_holding_days: 1 },
      { _id: a2, cash_holding_days: 3 },
    ], now)

    const [pipeline] = aggregate.mock.calls[0]
    const windows = pipeline[0].$match.$or
    expect(windows).toEqual([
      { agent_id: a1, collect_date: { $gte: new Date(now - DAY_MS) } },
      { agent_id: a2, collect_date: { $gte: new Date(now - 3 * DAY_MS) } },
    ])
  })

  it('skips the query when the bank has no agents', async () => {
    const aggregate = jest.spyOn(Transaction, 'aggregate')

    const net = await netCashByAgent(new mongoose.Types.ObjectId(), [])

    expect(net.size).toBe(0)
    expect(aggregate).not.toHaveBeenCalled()
  })
})
