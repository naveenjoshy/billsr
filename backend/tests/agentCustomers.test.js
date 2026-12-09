import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { getAgentCustomersList } from '../controllers/agent.customers.controller.js'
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
  afterEach(() => jest.restoreAllMocks())

  it('builds stats and latest balance from database summary rows, not from the full history', async () => {
    const agentId = new mongoose.Types.ObjectId()
    const bankId = new mongoose.Types.ObjectId()
    const custId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()

    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: agentId, bank_id: bankId, user_id: 'u1' }))
    jest.spyOn(Customer, 'find').mockImplementation(() => chain([{ _id: custId, name: 'Shop', shop_name: 'S', status: 'A' }]))
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
    jest.spyOn(CustomerScheme, 'find').mockImplementation(() => ({
      populate: () => chain([{ customer_id: custId, scheme_id: { _id: schemeId, scheme_name: 'Daily' }, scheme_opening_amount: 0 }]),
    }))
    const fullHistoryMock = jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
    const aggregateMock = jest.spyOn(Transaction, 'aggregate').mockImplementation(async (pipeline) => {
      const isStats = pipeline.some((stage) => stage.$group && 'txCount' in stage.$group)
      return isStats
        ? [{ _id: custId, totalDeposits: 150, totalWithdrawals: 40, monthCollections: 100, monthTxCount: 2, txCount: 4, lastTxDate: new Date('2026-12-01') }]
        : [{ _id: { customer_id: custId, scheme_id: schemeId }, balance: mongoose.Types.Decimal128.fromString('110.50') }]
    })

    const res = createMockRes()
    await getAgentCustomersList({ auth: { sub: 'u1' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(fullHistoryMock.mock.calls.length, 0)
    assert.equal(aggregateMock.mock.calls.length, 2)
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
