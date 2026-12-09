import { jest, describe, it, expect, afterEach } from '@jest/globals'
import mongoose from 'mongoose'
import { DAY_MS, netCashByAgent } from '../controllers/bank.common.js'
import { Transaction } from '../models/Transaction.js'

const chain = (rows) => ({ select() { return this }, lean: async () => rows })

describe('netCashByAgent', () => {
  afterEach(() => jest.restoreAllMocks())

  it('nets deposits and withdrawals inside each agent window and ignores older rows', async () => {
    const now = Date.UTC(2026, 11, 9)
    const a1 = new mongoose.Types.ObjectId()
    const a2 = new mongoose.Types.ObjectId()
    const agents = [
      { _id: a1, cash_holding_days: 1 },
      { _id: a2, cash_holding_days: 3 },
    ]
    const rows = [
      { agent_id: a1, transact_type: 'D', transact_amt: 100, collect_date: new Date(now - 1000) },
      { agent_id: a1, transact_type: 'W', transact_amt: '30', collect_date: new Date(now - 2000) },
      { agent_id: a1, transact_type: 'D', transact_amt: 500, collect_date: new Date(now - 2 * DAY_MS) },
      { agent_id: a2, transact_type: 'D', transact_amt: 50, collect_date: new Date(now - 2 * DAY_MS) },
    ]
    jest.spyOn(Transaction, 'find').mockImplementation(() => chain(rows))

    const net = await netCashByAgent(new mongoose.Types.ObjectId(), agents, now)

    expect(net.get(String(a1))).toEqual({ rawHeld: 70, oldestMs: now - 2000 })
    expect(net.get(String(a2))).toEqual({ rawHeld: 50, oldestMs: now - 2 * DAY_MS })
  })

  it('reports zero held and no oldest row for an agent with no cash', async () => {
    const agentId = new mongoose.Types.ObjectId()
    jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))

    const net = await netCashByAgent(new mongoose.Types.ObjectId(), [{ _id: agentId }])

    expect(net.get(String(agentId))).toEqual({ rawHeld: 0, oldestMs: Infinity })
  })

  it('skips the query when the bank has no agents', async () => {
    const find = jest.spyOn(Transaction, 'find')

    const net = await netCashByAgent(new mongoose.Types.ObjectId(), [])

    expect(net.size).toBe(0)
    expect(find).not.toHaveBeenCalled()
  })
})
