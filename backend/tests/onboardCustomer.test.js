import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { onboardCustomer } from '../controllers/agent.customers.controller.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { TxLock } from '../models/TxLock.js'
import { stubDistributedTxLock, restoreDistributedTxLock } from './distributedLockStub.js'
import { User } from '../models/User.js'
import { createMockRes, chain } from './helpers.js'



describe('onboardCustomer account numbers', () => {
  beforeEach(() => {
    stubDistributedTxLock()
    // Every requested scheme is active and in the agent's bank.
    jest.spyOn(Scheme, 'updateMany').mockImplementation(async (filter) => ({ matchedCount: filter._id.$in.length }))
    jest.spyOn(Scheme, 'countDocuments').mockImplementation(async (filter) => filter._id.$in.length)
  })
  afterEach(() => {
    restoreDistributedTxLock()
    jest.restoreAllMocks()
  })

  it('answers 400 and saves nothing when the phone number is not a number', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: new mongoose.Types.ObjectId() }))
    jest.spyOn(User, 'findById').mockImplementation(() => chain({ name: 'Agent One' }))
    const create = jest.spyOn(Customer, 'create')
    const res = createMockRes()
    await onboardCustomer({
      auth: { sub: String(new mongoose.Types.ObjectId()) },
      body: { name: 'Ravi Stores', phone: 'abc', shopName: 'Ravi Stores', address: 'Market Road' },
    }, res)

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /Phone must be/)
    assert.equal(create.mock.calls.length, 0)
  })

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
    assert.match(res.body.message, /already assigned to another customer/)
    assert.equal(enrollment.mock.calls.length, 0)
  })

  it('does not report a duplicate on another field as an account number clash', async () => {
    const agentId = new mongoose.Types.ObjectId()
    const userId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }))
    jest.spyOn(User, 'findById').mockImplementation(() => chain({ name: 'Agent One', userID: 'AG1' }))
    jest.spyOn(Customer, 'create').mockImplementation(async () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000, keyPattern: { phone: 1 } })
    })
    jest.spyOn(CustomerScheme, 'create').mockImplementation(async () => ({}))

    const res = createMockRes()
    await assert.rejects(onboardCustomer({
      auth: { sub: String(userId) },
      body: {
        name: 'Ravi Stores',
        phone: '9876543210',
        shopName: 'Ravi Stores',
        address: 'Market Road',
        category: 'Retail',
        schemeId: String(schemeId),
        schemeTargets: { [String(schemeId)]: 500 },
        accountNo: 'ACC-1002',
      },
    }, res), { code: 11000 })
    assert.notEqual(res.statusCode, 409)
  })
  it('answers 400 and creates no customer when a selected scheme is not active in the agent bank', async () => {
    const agentId = new mongoose.Types.ObjectId()
    const userId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }))
    jest.spyOn(User, 'findById').mockImplementation(() => chain({ name: 'Agent One', userID: 'AG1' }))
    const lease = jest.spyOn(TxLock, 'findOneAndUpdate')
    jest.spyOn(Scheme, 'countDocuments').mockImplementation(async () => 0)
    jest.spyOn(Scheme, 'updateMany').mockImplementation(async () => ({ matchedCount: 0 }))
    const create = jest.spyOn(Customer, 'create').mockImplementation(async () => ({}))

    const res = createMockRes()
    await onboardCustomer({
      auth: { sub: String(userId) },
      body: {
        name: 'Ravi Stores', phone: '9876543210', shopName: 'Ravi Stores', address: 'Market Road',
        category: 'Retail', schemeId: String(schemeId), schemeTargets: { [String(schemeId)]: 500 }, accountNo: 'ACC-1003',
      },
    }, res)

    assert.equal(res.statusCode, 400)
    assert.equal(create.mock.calls.length, 0)
    expect(lease).not.toHaveBeenCalled()
  })
})
