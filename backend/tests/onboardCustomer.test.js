import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { onboardCustomer } from '../controllers/agent.customers.controller.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { User } from '../models/User.js'

const chain = (value) => ({ select() { return this }, lean: async () => value })

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
  }
}

describe('onboardCustomer account numbers', () => {
  afterEach(() => jest.restoreAllMocks())

  it('answers 409 and saves nothing when the account number is already used by another customer', async () => {
    const agentId = new mongoose.Types.ObjectId()
    const userId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }))
    jest.spyOn(User, 'findById').mockImplementation(() => chain({ name: 'Agent One', userID: 'AG1' }))
    // The unique index on account_no rejects the second customer with the same number.
    jest.spyOn(Customer, 'create').mockImplementation(async () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000, keyPattern: { account_no: 1 } })
    })
    const enrollment = jest.spyOn(CustomerScheme, 'create').mockImplementation(async () => ({}))

    const res = createMockRes()
    await onboardCustomer({
      auth: { sub: String(userId) },
      body: {
        name: 'Ravi Stores',
        phone: '9876543210',
        shopName: 'Ravi Stores',
        address: 'Market Road',
        category: 'Retail',
        schemeId: String(schemeId),
        schemeTargets: { [String(schemeId)]: 500 },
        accountNo: 'ACC-1001',
      },
    }, res)

    assert.equal(res.statusCode, 409)
    assert.match(res.body.message, /already used by another customer/)
    assert.equal(enrollment.mock.calls.length, 0)
  })
})
