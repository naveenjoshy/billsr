import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'

import { reallocateAgentCustomers } from '../controllers/bank.agent.reallocation.controller.js'
import { reallocateSingleCustomer } from '../controllers/bank.customers.controller.js'
import { listBankCustomers } from '../controllers/bank.customer.directory.controller.js'
import { approveCustomerEnrollment } from '../controllers/bank.customer.approvals.controller.js'
import {
  rejectCancellation,
} from '../controllers/bank.transactions.controller.js'
import { Agent } from '../models/Agent.js'
import { stubDistributedTxLock, restoreDistributedTxLock } from './distributedLockStub.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Route } from '../models/Route.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { TxLock } from '../models/TxLock.js'
import { createMockRes } from './helpers.js'


function makeChainableQuery(resolvedValue) {
  const query = {
    select() { return this },
    session() { return this },
    populate() { return this },
    lean() { return Promise.resolve(resolvedValue) },
    then(resolve, reject) {
      return Promise.resolve(resolvedValue).then(resolve, reject)
    },
  }
  return query
}

function stubBankContext() {
  const userId = new mongoose.Types.ObjectId().toString()
  const bankId = new mongoose.Types.ObjectId()
  jest.spyOn(Bank, 'findOne').mockImplementation(() => makeChainableQuery({ _id: bankId, user_id: userId, bank_name: 'Test Bank' }))
  jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
  // A move also remembers the earlier agent and clears their routes.
  jest.spyOn(Customer, 'find').mockImplementation(() => makeChainableQuery([]))
  jest.spyOn(Customer, 'updateMany').mockImplementation(async () => ({ modifiedCount: 0 }))
  jest.spyOn(Route, 'updateMany').mockImplementation(async () => ({ modifiedCount: 0 }))
  return { userId, bankId }
}

describe('bank approval and reassign actions', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())

  it('rejectCancellation restores a pending transaction to Accepted (A)', async () => {
    const { userId } = stubBankContext()
    const txId = new mongoose.Types.ObjectId()
    jest.spyOn(Transaction, 'findOneAndUpdate').mockImplementation(() =>
      makeChainableQuery({ _id: txId, receipt_no: 'REC-100', transaction_status: 'A' }))

    const res = createMockRes()
    await rejectCancellation({ auth: { sub: userId }, params: { id: txId.toString() } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.status, 'A')
    assert.equal(res.body.receiptNo, 'REC-100')
  })

  it('rejectCancellation returns 409 when transaction is not pending or already handed over', async () => {
    const { userId } = stubBankContext()
    const txId = new mongoose.Types.ObjectId()
    jest.spyOn(Transaction, 'findOneAndUpdate').mockImplementation(() => makeChainableQuery(null))

    const res = createMockRes()
    await rejectCancellation({ auth: { sub: userId }, params: { id: txId.toString() } }, res)

    assert.equal(res.statusCode, 409)
  })

  it('approveCustomerEnrollment activates a pending customer in the bank', async () => {
    const { userId, bankId } = stubBankContext()
    const custId = new mongoose.Types.ObjectId()
    const customerDoc = {
      _id: custId,
      bank_id: bankId,
      name: 'Maya Stores',
      shop_name: 'Maya General',
      status: 'P',
      is_approved: false,
      approval_status: 'PENDING_ENROLLMENT',
      audit_trail: {},
      async save() {},
    }
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => customerDoc)

    const res = createMockRes()
    await approveCustomerEnrollment({ auth: { sub: userId }, params: { id: custId.toString() } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(customerDoc.status, 'A')
    assert.equal(customerDoc.is_approved, true)
    assert.equal(customerDoc.approval_status, 'APPROVED')
  })

  it('approveCustomerEnrollment returns 404 when customer is not in the bank', async () => {
    const { userId } = stubBankContext()
    const custId = new mongoose.Types.ObjectId()
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => null)

    const res = createMockRes()
    await approveCustomerEnrollment({ auth: { sub: userId }, params: { id: custId.toString() } }, res)

    assert.equal(res.statusCode, 404)
  })

  it('reallocateAgentCustomers moves customers to an active destination agent', async () => {
    const { userId, bankId } = stubBankContext()
    const sourceId = new mongoose.Types.ObjectId()
    const targetId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockImplementation((query) => {
      if (String(query._id) === String(sourceId)) {
        return makeChainableQuery({ _id: sourceId, bank_id: bankId, user_id: { name: 'Source', userID: 'A1', is_active: true } })
      }
      return makeChainableQuery({ _id: targetId, bank_id: bankId, user_id: { name: 'Target', userID: 'A2', is_active: true } })
    })
    jest.spyOn(Customer, 'updateMany').mockImplementation(async () => ({ modifiedCount: 3 }))
    jest.spyOn(Customer, 'countDocuments').mockImplementation(async () => 3)

    const res = createMockRes()
    await reallocateAgentCustomers(
      {
        auth: { sub: userId },
        body: { sourceAgentId: sourceId.toString(), targetAgentId: targetId.toString(), reason: 'Leave cover' },
      },
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.reallocatedCount, 3)
  })

  it('reallocateAgentCustomers refuses reallocation to a suspended agent with 400', async () => {
    const { userId, bankId } = stubBankContext()
    const sourceId = new mongoose.Types.ObjectId()
    const targetId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockImplementation((query) => {
      if (String(query._id) === String(sourceId)) {
        return makeChainableQuery({ _id: sourceId, bank_id: bankId, user_id: { name: 'Source', userID: 'A1', is_active: true } })
      }
      return makeChainableQuery({ _id: targetId, bank_id: bankId, user_id: { name: 'Suspended', userID: 'A2', is_active: false } })
    })

    const res = createMockRes()
    await reallocateAgentCustomers(
      {
        auth: { sub: userId },
        body: { sourceAgentId: sourceId.toString(), targetAgentId: targetId.toString() },
      },
      res,
    )

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /suspended/i)
  })

  it('reallocateSingleCustomer reassigns a customer to the target agent', async () => {
    const { userId, bankId } = stubBankContext()
    const custId = new mongoose.Types.ObjectId()
    const oldAgentId = new mongoose.Types.ObjectId()
    const targetAgentId = new mongoose.Types.ObjectId()
    const customerDoc = {
      _id: custId,
      bank_id: bankId,
      name: 'Kiran Mart',
      agent_id: { _id: oldAgentId, user_id: { name: 'Old Agent', userID: 'A1' } },
      audit_trail: {},
      async save() {},
    }
    jest.spyOn(Customer, 'findOne').mockImplementation(() => makeChainableQuery(customerDoc))
    jest.spyOn(Agent, 'findOne').mockImplementation(() =>
      makeChainableQuery({ _id: targetAgentId, bank_id: bankId, user_id: { name: 'New Agent', userID: 'A2', is_active: true } }))

    const res = createMockRes()
    await reallocateSingleCustomer(
      {
        auth: { sub: userId },
        params: { id: custId.toString() },
        body: { targetAgentId: targetAgentId.toString(), reason: 'Route rebalance' },
      },
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.equal(String(customerDoc.agent_id), String(targetAgentId))
    assert.equal(res.body.customer.agentId, String(targetAgentId))
  })

  it('reallocateSingleCustomer refuses a suspended agent and moves nothing', async () => {
    const { userId, bankId } = stubBankContext()
    const custId = new mongoose.Types.ObjectId()
    const targetAgentId = new mongoose.Types.ObjectId()
    const customerDoc = { _id: custId, bank_id: bankId, name: 'Kiran Mart', audit_trail: {}, save: jest.fn(async () => {}) }
    jest.spyOn(Customer, 'findOne').mockImplementation(() => makeChainableQuery(customerDoc))
    jest.spyOn(Agent, 'findOne').mockImplementation(() =>
      makeChainableQuery({ _id: targetAgentId, bank_id: bankId, user_id: { name: 'Gone', userID: 'A2', is_active: false } }))

    const res = createMockRes()
    await reallocateSingleCustomer({ auth: { sub: userId }, params: { id: custId.toString() }, body: { targetAgentId: targetAgentId.toString() } }, res)

    assert.equal(res.statusCode, 400)
    assert.equal(customerDoc.save.mock.calls.length, 0)
  })

  it('does not report success when the commit fails', async () => {
    const { userId, bankId } = stubBankContext()
    const custId = new mongoose.Types.ObjectId()
    const customerDoc = { _id: custId, bank_id: bankId, name: 'Maya Stores', status: 'P', audit_trail: {}, async save() {} }
    jest.spyOn(Customer, 'findOne').mockImplementation(() => makeChainableQuery(customerDoc))
    jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
      withTransaction: async (fn) => { await fn(); throw new Error('commit failed') },
      endSession: async () => {},
    }))
    jest.spyOn(console, 'error').mockImplementation(() => {})

    const res = createMockRes()
    await approveCustomerEnrollment({ auth: { sub: userId }, params: { id: custId.toString() } }, res)

    assert.equal(res.statusCode, 500)
  })

  it('reallocateSingleCustomer audit entry records the old agent as previous_value', async () => {
    const { userId, bankId } = stubBankContext()
    const custId = new mongoose.Types.ObjectId()
    const oldAgentId = new mongoose.Types.ObjectId()
    const targetAgentId = new mongoose.Types.ObjectId()
    const customerDoc = {
      _id: custId,
      bank_id: bankId,
      name: 'Kiran Mart',
      agent_id: { _id: oldAgentId, user_id: { name: 'Old Agent', userID: 'A1' } },
      audit_trail: {},
      async save() {},
    }
    jest.spyOn(Customer, 'findOne').mockImplementation(() => makeChainableQuery(customerDoc))
    jest.spyOn(Agent, 'findOne').mockImplementation(() =>
      makeChainableQuery({ _id: targetAgentId, bank_id: bankId, user_id: { name: 'New Agent', userID: 'A2', is_active: true } }))
    const audit = jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)

    await reallocateSingleCustomer(
      { auth: { sub: userId }, params: { id: custId.toString() }, body: { targetAgentId: targetAgentId.toString() } },
      createMockRes(),
    )

    assert.equal(audit.mock.calls[0][0][0].previous_value, String(oldAgentId))
    assert.equal(audit.mock.calls[0][0][0].new_value, String(targetAgentId))
  })

  it('reallocateSingleCustomer answers 503 and moves nothing while the customer lock is busy', async () => {
    const { userId, bankId } = stubBankContext()
    const custId = new mongoose.Types.ObjectId()
    const oldAgentId = new mongoose.Types.ObjectId()
    const targetAgentId = new mongoose.Types.ObjectId()
    const customerDoc = {
      _id: custId,
      bank_id: bankId,
      name: 'Kiran Mart',
      agent_id: { _id: oldAgentId, user_id: { name: 'Old Agent', userID: 'A1' } },
      audit_trail: {},
      save: jest.fn(async () => {}),
    }
    jest.spyOn(Customer, 'findOne').mockImplementation(() => makeChainableQuery(customerDoc))
    jest.spyOn(Agent, 'findOne').mockImplementation(() =>
      makeChainableQuery({ _id: targetAgentId, bank_id: bankId, user_id: { name: 'New Agent', userID: 'A2', is_active: true } }))
    // Another process holds the customer lock: every attempt hits a duplicate key.
    jest.spyOn(TxLock, 'findOneAndUpdate').mockRejectedValue(Object.assign(new Error('duplicate key'), { code: 11000 }))
    jest.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(60_000)

    const res = createMockRes()
    await reallocateSingleCustomer(
      { auth: { sub: userId }, params: { id: custId.toString() }, body: { targetAgentId: targetAgentId.toString() } },
      res,
    )

    assert.equal(res.statusCode, 503)
    assert.equal(customerDoc.save.mock.calls.length, 0)
    assert.equal(String(customerDoc.agent_id._id), String(oldAgentId))
  })

  it('reallocateSingleCustomer returns 404 when target agent is not in the bank', async () => {
    const { userId, bankId } = stubBankContext()
    const custId = new mongoose.Types.ObjectId()
    const targetAgentId = new mongoose.Types.ObjectId()
    jest.spyOn(Customer, 'findOne').mockImplementation(() =>
      makeChainableQuery({ _id: custId, bank_id: bankId, name: 'Kiran Mart', audit_trail: {} }))
    jest.spyOn(Agent, 'findOne').mockImplementation(() => makeChainableQuery(null))

    const res = createMockRes()
    await reallocateSingleCustomer(
      {
        auth: { sub: userId },
        params: { id: custId.toString() },
        body: { targetAgentId: targetAgentId.toString() },
      },
      res,
    )

    assert.equal(res.statusCode, 404)
  })
})

describe('bank customer list paging', () => {
  it('caps pageSize at 100 so one request cannot pull the whole customer table', async () => {
    const { userId } = stubBankContext()
    jest.spyOn(Customer, 'aggregate').mockImplementation(async () => [])
    jest.spyOn(Customer, 'countDocuments').mockImplementation(async () => 0)
    jest.spyOn(Customer, 'find').mockImplementation(() => makeChainableQuery([]))
    jest.spyOn(Customer, 'populate').mockImplementation(async (rows) => rows)
    jest.spyOn(Agent, 'find').mockImplementation(() => makeChainableQuery([]))
    jest.spyOn(Scheme, 'find').mockImplementation(() => makeChainableQuery([]))
    jest.spyOn(CustomerScheme, 'find').mockImplementation(() => makeChainableQuery([]))

    const res = createMockRes()
    await listBankCustomers({ auth: { sub: userId }, query: { pageSize: '1000' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.pagination.pageSize, 100)
  })
})
