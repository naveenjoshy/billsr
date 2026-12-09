import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import {
  listAgents,
} from '../controllers/bank.agents.controller.js'
import {
  getBankCustomerTransactionReport,
} from '../controllers/bank.reports.controller.js'
import {
  createScheme,
  updateScheme,
  deleteScheme,
} from '../controllers/bank.schemes.controller.js'
import {
  getAuditEvents,
} from '../controllers/bank.transactions.controller.js'
import { getCustomerTransactionReport } from '../controllers/agent.reports.controller.js'
import { updateAgentCustomer } from '../controllers/agent.customers.controller.js'
import { requireRole } from '../middleware/auth.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { stubDistributedTxLock, restoreDistributedTxLock } from './distributedLockStub.js'

function createMockRes() {
  return {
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
}

function makeChainableQuery(result) {
  const query = {
    sort() { return query },
    limit() { return query },
    select() { return query },
    populate() { return query },
    lean: async () => result,
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject)
    },
  }
  return query
}

describe('cross-user ownership isolation', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())

  it('user A creates a scheme and customer; user B gets 404 on read, update, and delete', async () => {
    const userAId = new mongoose.Types.ObjectId().toString()
    const userBId = new mongoose.Types.ObjectId().toString()
    const bankAId = new mongoose.Types.ObjectId()
    const bankBId = new mongoose.Types.ObjectId()
    const customerAId = new mongoose.Types.ObjectId()

    const schemesStore = []
    const customersStore = [
      { _id: customerAId, bank_id: bankAId, agent_id: new mongoose.Types.ObjectId(), name: 'Customer A' },
    ]

    jest.spyOn(Bank, 'findOne').mockImplementation((filter) => {
      if (String(filter.user_id) === userAId) return makeChainableQuery({ _id: bankAId, user_id: userAId, bank_name: 'Bank A' })
      if (String(filter.user_id) === userBId) return makeChainableQuery({ _id: bankBId, user_id: userBId, bank_name: 'Bank B' })
      return makeChainableQuery(null)
    })

    jest.spyOn(Scheme, 'create').mockImplementation(async (doc) => {
      const saved = { _id: new mongoose.Types.ObjectId(), ...doc }
      schemesStore.push(saved)
      return { ...saved, toObject: () => saved }
    })

    jest.spyOn(Scheme, 'findOne').mockImplementation((filter) => {
      const match = schemesStore.find(
        (s) => String(s._id) === String(filter._id) && String(s.bank_id) === String(filter.bank_id),
      ) || null
      return makeChainableQuery(match)
    })

    const deleteOneMock = jest.spyOn(Scheme, 'deleteOne').mockImplementation(async () => ({ deletedCount: 0 }))

    jest.spyOn(Customer, 'findOne').mockImplementation((filter) => {
      const match = customersStore.find(
        (c) => String(c._id) === String(filter._id) && String(c.bank_id) === String(filter.bank_id),
      ) || null
      return makeChainableQuery(match)
    })

    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))

    // 1. User A creates a scheme
    const createRes = createMockRes()
    await createScheme(
      { auth: { sub: userAId }, body: { scheme_name: 'Bank A Private Scheme' } },
      createRes,
    )
    assert.equal(createRes.statusCode, 201)
    const createdSchemeId = createRes.body.scheme._id

    // 2. User B tries to READ User A's customer record
    const readRes = createMockRes()
    await getBankCustomerTransactionReport(
      { auth: { sub: userBId }, params: { id: customerAId.toString() }, query: {} },
      readRes,
    )
    assert.equal(readRes.statusCode, 404)

    // 3. User B tries to UPDATE User A's scheme
    const updateRes = createMockRes()
    await updateScheme(
      { auth: { sub: userBId }, params: { id: createdSchemeId }, body: { scheme_name: 'Hijacked' } },
      updateRes,
    )
    assert.equal(updateRes.statusCode, 404)

    // 4. User B tries to DELETE User A's scheme
    const deleteRes = createMockRes()
    await deleteScheme(
      { auth: { sub: userBId }, params: { id: createdSchemeId } },
      deleteRes,
    )
    assert.equal(deleteRes.statusCode, 404)
    assert.equal(deleteOneMock.mock.calls.length, 0)
  })

  it('agent B gets 404 when trying to read or update agent A customer', async () => {
    const agentAUserId = new mongoose.Types.ObjectId().toString()
    const agentBUserId = new mongoose.Types.ObjectId().toString()
    const agentAId = new mongoose.Types.ObjectId()
    const agentBId = new mongoose.Types.ObjectId()
    const bankId = new mongoose.Types.ObjectId()
    const customerAId = new mongoose.Types.ObjectId().toString()

    const customersStore = [{ _id: customerAId, agent_id: agentAId, bank_id: bankId, name: 'Cust A' }]

    jest.spyOn(Agent, 'findOne').mockImplementation((filter) => {
      if (String(filter.user_id) === agentAUserId) return makeChainableQuery({ _id: agentAId, user_id: agentAUserId, bank_id: bankId })
      if (String(filter.user_id) === agentBUserId) return makeChainableQuery({ _id: agentBId, user_id: agentBUserId, bank_id: bankId })
      return makeChainableQuery(null)
    })
    jest.spyOn(User, 'findById').mockImplementation(() => makeChainableQuery({ userID: 'AGT-B', name: 'Agent B' }))
    jest.spyOn(Bank, 'findById').mockImplementation(() => makeChainableQuery({ bank_name: 'Test Bank' }))

    jest.spyOn(Customer, 'findOne').mockImplementation((filter) => {
      const match = customersStore.find(
        (c) => String(c._id) === String(filter._id) && String(c.agent_id) === String(filter.agent_id),
      ) || null
      return makeChainableQuery(match)
    })

    // Agent B tries to READ Agent A's customer
    const readRes = createMockRes()
    await getCustomerTransactionReport(
      { auth: { sub: agentBUserId }, params: { id: customerAId }, query: {} },
      readRes,
    )
    assert.equal(readRes.statusCode, 404)

    // Agent B tries to UPDATE Agent A's customer
    const updateRes = createMockRes()
    await updateAgentCustomer(
      { auth: { sub: agentBUserId }, params: { id: customerAId }, body: { name: 'Tampered' } },
      updateRes,
    )
    assert.equal(updateRes.statusCode, 404)
  })

  it('returns 403 when an Agent role attempts to access a Bank-only route', () => {
    const middleware = requireRole('Bank')
    const req = { auth: { sub: 'u1', role: 'Agent' } }
    const res = createMockRes()
    let nextCalled = false

    middleware(req, res, () => {
      nextCalled = true
    })

    assert.equal(nextCalled, false)
    assert.equal(res.statusCode, 403)
  })

  it('excludes other banks audit events in getAuditEvents', async () => {
    const bankAUserId = new mongoose.Types.ObjectId().toString()
    const bankAId = new mongoose.Types.ObjectId()
    const bankBId = new mongoose.Types.ObjectId()
    const agentAId = new mongoose.Types.ObjectId()
    const agentBId = new mongoose.Types.ObjectId()

    const allAuditLogs = [
      {
        _id: new mongoose.Types.ObjectId(),
        bank_id: bankAId,
        collection_name: 'agents',
        document_id: agentAId,
        description: 'Bank A agent updated',
        action: 'UPDATE',
        updated_date: new Date('2026-01-02T10:00:00Z'),
        updated_by: { name: 'Bank A Admin' },
      },
      {
        _id: new mongoose.Types.ObjectId(),
        bank_id: bankBId,
        collection_name: 'agents',
        document_id: agentBId,
        description: 'Bank B secret staff event',
        action: 'SUSPEND',
        updated_date: new Date('2026-01-02T11:00:00Z'),
        updated_by: { name: 'Bank B Admin' },
      },
    ]

    jest.spyOn(Bank, 'findOne').mockImplementation(() => makeChainableQuery({ _id: bankAId, user_id: bankAUserId }))
    jest.spyOn(Transaction, 'find').mockImplementation(() => makeChainableQuery([]))

    jest.spyOn(AuditLog, 'find').mockImplementation((filter) => {
      const matched = allAuditLogs.filter(
        (log) =>
          String(log.bank_id) === String(filter.bank_id) &&
          (!filter.collection_name?.$in || filter.collection_name.$in.includes(log.collection_name)),
      )
      return makeChainableQuery(matched)
    })

    const res = createMockRes()
    await getAuditEvents({ auth: { sub: bankAUserId }, query: {} }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.events.length, 1)
    assert.equal(res.body.events[0].description, 'Bank A agent updated')
    assert.equal(res.body.events.some((e) => e.description.includes('Bank B')), false)
  })

  it('excludes other banks audit events in listAgents', async () => {
    const bankAUserId = new mongoose.Types.ObjectId().toString()
    const bankAId = new mongoose.Types.ObjectId()
    const bankBId = new mongoose.Types.ObjectId()

    const allAuditLogs = [
      {
        _id: new mongoose.Types.ObjectId(),
        bank_id: bankAId,
        collection_name: 'agents',
        document_id: new mongoose.Types.ObjectId(),
        description: 'Bank A agent updated',
        action: 'UPDATE',
        updated_date: new Date('2026-01-02T10:00:00Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        bank_id: bankBId,
        collection_name: 'agents',
        document_id: new mongoose.Types.ObjectId(),
        description: 'Bank B secret staff event',
        action: 'SUSPEND',
        updated_date: new Date('2026-01-02T11:00:00Z'),
      },
    ]

    jest.spyOn(Bank, 'findOne').mockImplementation(() =>
      makeChainableQuery({
        _id: bankAId,
        user_id: bankAUserId,
        bank_name: 'Bank A',
        license_expiry: new Date(Date.now() + 30 * 86400000),
      }))
    jest.spyOn(Agent, 'find').mockImplementation(() => makeChainableQuery([]))
    jest.spyOn(Transaction, 'find').mockImplementation(() => makeChainableQuery([]))
    jest.spyOn(AuditLog, 'find').mockImplementation((filter) => {
      const matched = allAuditLogs.filter(
        (log) =>
          String(log.bank_id) === String(filter.bank_id) &&
          (!filter.collection_name?.$in || filter.collection_name.$in.includes(log.collection_name)),
      )
      return makeChainableQuery(matched)
    })

    const res = createMockRes()
    await listAgents({ auth: { sub: bankAUserId }, query: { date: '2026-01-02' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.auditEvents.length, 1)
    assert.equal(res.body.auditEvents[0].description, 'Bank A agent updated')
    assert.equal(res.body.auditEvents.some((e) => e.description.includes('Bank B')), false)
  })
})
