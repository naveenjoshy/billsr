import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { listAgents } from '../controllers/bank.agents.controller.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { Transaction } from '../models/Transaction.js'

function chain(result) {
  const q = { sort: () => q, select: () => q, populate: () => q, limit: () => q, lean: async () => result }
  return q
}

function createMockRes() {
  return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this }, json(p) { this.body = p; return this } }
}

describe('listAgents recent entries', () => {
  afterEach(() => jest.restoreAllMocks())

  it('gives each agent only its own newest four entries', async () => {
    const bankId = new mongoose.Types.ObjectId()
    const agentA = new mongoose.Types.ObjectId()
    const agentB = new mongoose.Types.ObjectId()
    const custId = new mongoose.Types.ObjectId()
    const row = (agent, n) => ({
      _id: new mongoose.Types.ObjectId(),
      receipt_no: `REC-${agent === agentA ? 'A' : 'B'}-${n}`,
      transact_type: 'D',
      transaction_status: 'A',
      transact_amt: 100,
      customer_id: custId,
      collect_date: new Date(Date.UTC(2026, 0, 10 - n)),
      agent_id: agent,
    })
    // The database applies the limit of 4; the mock returns what that query would return.
    const rowsByAgent = {
      [String(agentA)]: [row(agentA, 1), row(agentA, 2), row(agentA, 3), row(agentA, 4)],
      [String(agentB)]: [row(agentB, 1)],
    }
    const agents = [
      { _id: agentA, user_id: { userID: 'AG1', name: 'Asha', is_active: true }, cash_holding_limit: 5000, cash_holding_days: 1 },
      { _id: agentB, user_id: { userID: 'AG2', name: 'Bala', is_active: true }, cash_holding_limit: 5000, cash_holding_days: 1 },
    ]

    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: bankId, bank_name: 'Bank', user_id: 'u-bank' }))
    jest.spyOn(Transaction, 'countDocuments').mockImplementation(async () => 1)
    jest.spyOn(Agent, 'find').mockImplementation(() => chain(agents))
    jest.spyOn(Transaction, 'aggregate').mockImplementation(async () => [])
    jest.spyOn(Customer, 'aggregate').mockImplementation(async () => [])
    jest.spyOn(Customer, 'find').mockImplementation(() => chain([{ _id: custId, name: 'Shop', account_no: '1001' }]))
    jest.spyOn(AuditLog, 'find').mockImplementation(() => chain([]))
    const limits = []
    jest.spyOn(Transaction, 'find').mockImplementation((filter) => {
      if (!filter.agent_id) return chain([])
      const q = chain(rowsByAgent[String(filter.agent_id)] || [])
      const base = q.limit
      q.limit = (n) => { limits.push(n); return base() }
      return q
    })

    const res = createMockRes()
    await listAgents({ query: {}, auth: { sub: 'u-bank' } }, res)

    assert.equal(res.statusCode, 200)
    const byName = Object.fromEntries(res.body.agents.map((a) => [a.name, a]))
    assert.deepEqual(byName.Asha.recent.map((r) => r.receiptNo), ['REC-A-1', 'REC-A-2', 'REC-A-3', 'REC-A-4'])
    assert.deepEqual(byName.Bala.recent.map((r) => r.receiptNo), ['REC-B-1'])
    assert.equal(byName.Asha.recent[0].customer, 'Shop')
    assert.deepEqual(limits, [4, 4])
  })
})
