import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { getAgentCustomersList } from '../controllers/agent.controller.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'

function chain(result) {
  const q = { sort: () => q, select: () => q, populate: () => q, lean: async () => result }
  return q
}

function createMockRes() {
  return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this }, json(p) { this.body = p; return this } }
}

describe('getAgentCustomersList stats', () => {
  afterEach((t) => t.mock.restoreAll())

  it('builds stats and latest balance from database summary rows, not from the full history', async (t) => {
    const agentId = new mongoose.Types.ObjectId()
    const bankId = new mongoose.Types.ObjectId()
    const custId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()

    t.mock.method(Agent, 'findOne', () => chain({ _id: agentId, bank_id: bankId, user_id: 'u1' }))
    t.mock.method(Customer, 'find', () => chain([{ _id: custId, name: 'Shop', shop_name: 'S', status: 'A' }]))
    t.mock.method(Scheme, 'find', () => chain([]))
    t.mock.method(CustomerScheme, 'find', () => ({
      populate: () => chain([{ customer_id: custId, scheme_id: { _id: schemeId, scheme_name: 'Daily' }, scheme_opening_amount: 0 }]),
    }))
    const fullHistoryMock = t.mock.method(Transaction, 'find', () => chain([]))
    const aggregateMock = t.mock.method(Transaction, 'aggregate', async (pipeline) => {
      const isStats = pipeline.some((stage) => stage.$group && 'txCount' in stage.$group)
      return isStats
        ? [{ _id: custId, totalDeposits: 150, totalWithdrawals: 40, monthCollections: 100, monthTxCount: 2, txCount: 4, lastTxDate: new Date('2026-12-01') }]
        : [{ _id: { customer_id: custId, scheme_id: schemeId }, balance: mongoose.Types.Decimal128.fromString('110.50') }]
    })

    const res = createMockRes()
    await getAgentCustomersList({ auth: { sub: 'u1' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(fullHistoryMock.mock.callCount(), 0)
    assert.equal(aggregateMock.mock.callCount(), 2)
    const [c] = res.body.customers
    assert.equal(c.totalBalance, 110.5)
    assert.deepEqual(c.stats, {
      totalDeposits: 150,
      totalWithdrawals: 40,
      monthCollections: 100,
      monthTxCount: 2,
      txCount: 4,
      lastTxDate: new Date('2026-12-01'),
    })
  })
})
