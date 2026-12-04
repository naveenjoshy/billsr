import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import mongoose from 'mongoose'

import {
  reallocateAgentCustomers,
} from '../controllers/bank.agents.controller.js'
import {
  approveCustomerEnrollment,
  listBankCustomers,
  reallocateSingleCustomer,
} from '../controllers/bank.customers.controller.js'
import {
  approveTransaction,
  rejectCancellation,
} from '../controllers/bank.transactions.controller.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
  }
  return res
}

function makeChainableQuery(resolvedValue) {
  const query = {
    select() { return this },
    populate() { return this },
    lean() { return Promise.resolve(resolvedValue) },
    then(resolve, reject) {
      return Promise.resolve(resolvedValue).then(resolve, reject)
    },
  }
  return query
}

function stubBankContext(t) {
  const userId = new mongoose.Types.ObjectId().toString()
  const bankId = new mongoose.Types.ObjectId()
  t.mock.method(Bank, 'findOne', () => makeChainableQuery({ _id: bankId, user_id: userId, bank_name: 'Test Bank' }))
  t.mock.method(AuditLog, 'create', async (doc) => doc)
  return { userId, bankId }
}

describe('bank approval and reassign actions', () => {
  afterEach((t) => t.mock.restoreAll())

  it('approveTransaction approves a pending transaction and logs an audit entry', async (t) => {
    const { userId } = stubBankContext(t)
    const txId = new mongoose.Types.ObjectId()
    t.mock.method(Transaction, 'findOneAndUpdate', () =>
      makeChainableQuery({ _id: txId, transaction_status: 'A' }),
    )

    const res = createMockRes()
    await approveTransaction({ auth: { sub: userId }, params: { id: txId.toString() } }, res)

    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body, { id: txId.toString(), status: 'A' })
  })

  it('approveTransaction returns 409 when transaction is not pending or not found', async (t) => {
    const { userId } = stubBankContext(t)
    const txId = new mongoose.Types.ObjectId()
    t.mock.method(Transaction, 'findOneAndUpdate', () => makeChainableQuery(null))

    const res = createMockRes()
    await approveTransaction({ auth: { sub: userId }, params: { id: txId.toString() } }, res)

    assert.equal(res.statusCode, 409)
  })

  it('rejectCancellation restores a pending transaction to Accepted (A)', async (t) => {
    const { userId } = stubBankContext(t)
    const txId = new mongoose.Types.ObjectId()
    t.mock.method(Transaction, 'findOneAndUpdate', () =>
      makeChainableQuery({ _id: txId, receipt_no: 'REC-100', transaction_status: 'A' }),
    )

    const res = createMockRes()
    await rejectCancellation({ auth: { sub: userId }, params: { id: txId.toString() } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.status, 'A')
    assert.equal(res.body.receiptNo, 'REC-100')
  })

  it('rejectCancellation returns 409 when transaction is not pending or already handed over', async (t) => {
    const { userId } = stubBankContext(t)
    const txId = new mongoose.Types.ObjectId()
    t.mock.method(Transaction, 'findOneAndUpdate', () => makeChainableQuery(null))

    const res = createMockRes()
    await rejectCancellation({ auth: { sub: userId }, params: { id: txId.toString() } }, res)

    assert.equal(res.statusCode, 409)
  })

  it('approveCustomerEnrollment activates a pending customer in the bank', async (t) => {
    const { userId, bankId } = stubBankContext(t)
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
    t.mock.method(Customer, 'findOne', async () => customerDoc)

    const res = createMockRes()
    await approveCustomerEnrollment({ auth: { sub: userId }, params: { id: custId.toString() } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(customerDoc.status, 'A')
    assert.equal(customerDoc.is_approved, true)
    assert.equal(customerDoc.approval_status, 'APPROVED')
  })

  it('approveCustomerEnrollment returns 404 when customer is not in the bank', async (t) => {
    const { userId } = stubBankContext(t)
    const custId = new mongoose.Types.ObjectId()
    t.mock.method(Customer, 'findOne', async () => null)

    const res = createMockRes()
    await approveCustomerEnrollment({ auth: { sub: userId }, params: { id: custId.toString() } }, res)

    assert.equal(res.statusCode, 404)
  })

  it('reallocateAgentCustomers moves customers to an active destination agent', async (t) => {
    const { userId, bankId } = stubBankContext(t)
    const sourceId = new mongoose.Types.ObjectId()
    const targetId = new mongoose.Types.ObjectId()
    t.mock.method(Agent, 'findOne', (query) => {
      if (String(query._id) === String(sourceId)) {
        return makeChainableQuery({ _id: sourceId, bank_id: bankId, user_id: { name: 'Source', userID: 'A1', is_active: true } })
      }
      return makeChainableQuery({ _id: targetId, bank_id: bankId, user_id: { name: 'Target', userID: 'A2', is_active: true } })
    })
    t.mock.method(Customer, 'updateMany', async () => ({ modifiedCount: 3 }))
    t.mock.method(Customer, 'countDocuments', async () => 3)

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

  it('reallocateAgentCustomers refuses reallocation to a suspended agent with 400', async (t) => {
    const { userId, bankId } = stubBankContext(t)
    const sourceId = new mongoose.Types.ObjectId()
    const targetId = new mongoose.Types.ObjectId()
    t.mock.method(Agent, 'findOne', (query) => {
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

  it('reallocateSingleCustomer reassigns a customer to the target agent', async (t) => {
    const { userId, bankId } = stubBankContext(t)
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
    t.mock.method(Customer, 'findOne', () => makeChainableQuery(customerDoc))
    t.mock.method(Agent, 'findOne', () =>
      makeChainableQuery({ _id: targetAgentId, bank_id: bankId, user_id: { name: 'New Agent', userID: 'A2', is_active: true } }),
    )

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

  it('reallocateSingleCustomer returns 404 when target agent is not in the bank', async (t) => {
    const { userId, bankId } = stubBankContext(t)
    const custId = new mongoose.Types.ObjectId()
    const targetAgentId = new mongoose.Types.ObjectId()
    t.mock.method(Customer, 'findOne', () =>
      makeChainableQuery({ _id: custId, bank_id: bankId, name: 'Kiran Mart', audit_trail: {} }),
    )
    t.mock.method(Agent, 'findOne', () => makeChainableQuery(null))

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
  it('caps pageSize at 100 so one request cannot pull the whole customer table', async (t) => {
    const { userId } = stubBankContext(t)
    t.mock.method(Customer, 'aggregate', async () => [])
    t.mock.method(Customer, 'countDocuments', async () => 0)
    t.mock.method(Customer, 'find', () => makeChainableQuery([]))
    t.mock.method(Customer, 'populate', async (rows) => rows)
    t.mock.method(Agent, 'find', () => makeChainableQuery([]))
    t.mock.method(Scheme, 'find', () => makeChainableQuery([]))
    t.mock.method(CustomerScheme, 'find', () => makeChainableQuery([]))

    const res = createMockRes()
    await listBankCustomers({ auth: { sub: userId }, query: { pageSize: '1000' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.pagination.pageSize, 100)
  })
})
