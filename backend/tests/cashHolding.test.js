import { jest, describe, it, expect, afterEach } from '@jest/globals'
import mongoose from 'mongoose'
import { netCashByAgent } from '../controllers/bank.common.js'
import { Transaction } from '../models/Transaction.js'

describe('netCashByAgent', () => {
  afterEach(() => jest.restoreAllMocks())

  it('maps database sums to each agent and gives zero to agents with no cash', async () => {
    const a1 = new mongoose.Types.ObjectId()
    const a2 = new mongoose.Types.ObjectId()
    const oldest = Date.UTC(2026, 11, 9)
    jest.spyOn(Transaction, 'aggregate').mockResolvedValue([
      { _id: a1, rawHeld: 70, oldest: new Date(oldest) },
    ])

    const net = await netCashByAgent(new mongoose.Types.ObjectId(), [{ _id: a1 }, { _id: a2 }])

    expect(net.get(String(a1))).toEqual({ rawHeld: 70, oldestMs: oldest })
    expect(net.get(String(a2))).toEqual({ rawHeld: 0, oldestMs: Infinity })
  })

  it('counts all cash not handed over, with no date cut-off', async () => {
    const a1 = new mongoose.Types.ObjectId()
    const aggregate = jest.spyOn(Transaction, 'aggregate').mockResolvedValue([])

    await netCashByAgent(new mongoose.Types.ObjectId(), [{ _id: a1, cash_holding_days: 1 }])

    const [{ $match }] = aggregate.mock.calls[0][0]
    expect($match.agent_id).toEqual({ $in: [a1] })
    expect($match.handover_status).toEqual({ $ne: 'handed_over' })
    expect($match).not.toHaveProperty('collect_date')
    expect($match).not.toHaveProperty('$or')
  })

  it('skips the query when the bank has no agents', async () => {
    const aggregate = jest.spyOn(Transaction, 'aggregate')

    const net = await netCashByAgent(new mongoose.Types.ObjectId(), [])

    expect(net.size).toBe(0)
    expect(aggregate).not.toHaveBeenCalled()
  })
})
