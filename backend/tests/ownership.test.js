import { describe, it, afterEach } from 'node:test'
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
import {
  getCustomerTransactionReport,
  updateAgentCustomer,
} from '../controllers/agent.controller.js'
import { requireRole } from '../middleware/auth.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'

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
  afterEach((t) => t.mock.restoreAll())

  it('user A creates a scheme and customer; user B gets 404 on read, update, and delete', async (t) => {
    const userAId = new mongoose.Types.ObjectId().toString()
    const userBId = new mongoose.Types.ObjectId().toString()
    const bankAId = new mongoose.Types.ObjectId()
    const bankBId = new mongoose.Types.ObjectId()
    const customerAId = new mongoose.Types.ObjectId()

    const schemesStore = []
    const customersStore = [
      { _id: customerAId, bank_id: bankAId, agent_id: new mongoose.Types.ObjectId(), name: 'Customer A' },
    ]

    t.mock.method(Bank, 'findOne', (filter) => {
      if (String(filter.user_id) === userAId) return makeChainableQuery({ _id: bankAId, user_id: userAId, bank_name: 'Bank A' })
      if (String(filter.user_id) === userBId) return makeChainableQuery({ _id: bankBId, user_id: userBId, bank_name: 'Bank B' })
      return makeChainableQuery(null)
    })

    t.mock.method(Scheme, 'create', async (doc) => {
      const saved = { _id: new mongoose.Types.ObjectId(), ...doc }
      schemesStore.push(saved)
      return { ...saved, toObject: () => saved }
    })

    t.mock.method(Scheme, 'findOne', (filter) => {
      const match = schemesStore.find(
        (s) => String(s._id) === String(filter._id) && String(s.bank_id) === String(filter.bank_id),
      ) || null
      return makeChainableQuery(match)
    })

    const deleteOneMock = t.mock.method(Scheme, 'deleteOne', async () => ({ deletedCount: 0 }))

    t.mock.method(Customer, 'findOne', (filter) => {
      const match = customersStore.find(
        (c) => String(c._id) === String(filter._id) && String(c.bank_id) === String(filter.bank_id),
      ) || null
      return makeChainableQuery(match)
    })

    t.mock.method(AuditLog, 'create', async () => ({}))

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
    assert.equal(deleteOneMock.mock.callCount(), 0)
  })

  it('agent B gets 404 when trying to read or update agent A customer', async (t) => {
    const agentAUserId = new mongoose.Types.ObjectId().toString()
    const agentBUserId = new mongoose.Types.ObjectId().toString()
    const agentAId = new mongoose.Types.ObjectId()
    const agentBId = new mongoose.Types.ObjectId()
    const bankId = new mongoose.Types.ObjectId()
    const customerAId = new mongoose.Types.ObjectId().toString()

    const customersStore = [{ _id: customerAId, agent_id: agentAId, bank_id: bankId, name: 'Cust A' }]

    t.mock.method(Agent, 'findOne', (filter) => {
      if (String(filter.user_id) === agentAUserId) return makeChainableQuery({ _id: agentAId, user_id: agentAUserId, bank_id: bankId })
      if (String(filter.user_id) === agentBUserId) return makeChainableQuery({ _id: agentBId, user_id: agentBUserId, bank_id: bankId })
      return makeChainableQuery(null)
    })
    t.mock.method(User, 'findById', () => makeChainableQuery({ userID: 'AGT-B', name: 'Agent B' }))
    t.mock.method(Bank, 'findById', () => makeChainableQuery({ bank_name: 'Test Bank' }))

    t.mock.method(Customer, 'findOne', (filter) => {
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

  it('excludes other banks audit events in getAuditEvents', async (t) => {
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

    t.mock.method(Bank, 'findOne', () => makeChainableQuery({ _id: bankAId, user_id: bankAUserId }))
    t.mock.method(Transaction, 'find', () => makeChainableQuery([]))

    t.mock.method(AuditLog, 'find', (filter) => {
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

  it('excludes other banks audit events in listAgents', async (t) => {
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

    t.mock.method(Bank, 'findOne', () =>
      makeChainableQuery({
        _id: bankAId,
        user_id: bankAUserId,
        bank_name: 'Bank A',
        license_expiry: new Date(Date.now() + 30 * 86400000),
      }),
    )
    t.mock.method(Agent, 'find', () => makeChainableQuery([]))
    t.mock.method(Transaction, 'find', () => makeChainableQuery([]))
    t.mock.method(AuditLog, 'find', (filter) => {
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
