import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { getAgentCustomersList, updateAgentCustomer } from '../controllers/agent.customers.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { stubDistributedTxLock, restoreDistributedTxLock } from './distributedLockStub.js'
import { createMockRes, chain } from './helpers.js'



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
    const aggregateMock = jest.spyOn(Transaction, 'aggregate').mockResolvedValue(
      [{ _id: custId, totalDeposits: 150, totalWithdrawals: 40, monthCollections: 100, monthTxCount: 2, txCount: 4, lastTxDate: new Date('2026-12-01') }],
    )
    // The latest balance comes from the shared helper, which reads only the newest entry per scheme.
    jest.spyOn(CustomerScheme, 'aggregate').mockResolvedValue(
      [{ customer_id: custId, entry: { scheme_id: schemeId, new_balance: mongoose.Types.Decimal128.fromString('110.50'), collect_date: new Date() } }],
    )
    jest.spyOn(Customer, 'aggregate').mockResolvedValue([])

    const res = createMockRes()
    await getAgentCustomersList({ auth: { sub: 'u1' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(fullHistoryMock.mock.calls.length, 0)
    assert.equal(aggregateMock.mock.calls.length, 1)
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

describe('agent edits wait for bank approval', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())

  function setupCustomer(pendingUpdate) {
    const agentId = new mongoose.Types.ObjectId()
    const bankId = new mongoose.Types.ObjectId()
    const customer = {
      _id: new mongoose.Types.ObjectId(),
      agent_id: agentId,
      bank_id: bankId,
      name: 'Old Name',
      shop_name: 'Shop',
      phone: '9000000001',
      email: null,
      address: 'Old address',
      type: 'Retail',
      account_no: 'AC1',
      pending_update: pendingUpdate,
      audit_trail: {},
      save: jest.fn(async () => {}),
    }
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: agentId, bank_id: bankId }))
    jest.spyOn(User, 'findById').mockImplementation(() => chain({ name: 'Agent One', userID: 'AGT1' }))
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => customer)
    jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
    return customer
  }

  it('refuses a new edit with 409 while an earlier edit still waits for bank approval', async () => {
    const customer = setupCustomer({ name: 'Waiting Name' })
    const res = createMockRes()

    await updateAgentCustomer({ auth: { sub: 'agent-user' }, params: { id: String(customer._id) }, body: { name: 'Second Name' } }, res)

    assert.equal(res.statusCode, 409)
    assert.match(res.body.message, /waiting for bank approval/)
    assert.equal(customer.save.mock.calls.length, 0)
    assert.equal(customer.pending_update.name, 'Waiting Name')
  })

  it('refuses an edit while the customer enrollment is still pending bank approval', async () => {
    const customer = setupCustomer(null)
    customer.status = 'P'
    customer.approval_status = 'PENDING_ENROLLMENT'
    const res = createMockRes()

    await updateAgentCustomer({ auth: { sub: 'agent-user' }, params: { id: String(customer._id) }, body: { name: 'Early Edit' } }, res)

    assert.equal(res.statusCode, 409)
    assert.match(res.body.message, /waiting for bank approval/)
    assert.equal(customer.save.mock.calls.length, 0)
    assert.equal(customer.pending_update, null)
  })

  it('accepts an edit once the bank has approved the earlier one', async () => {
    const customer = setupCustomer(null)
    const res = createMockRes()

    await updateAgentCustomer({ auth: { sub: 'agent-user' }, params: { id: String(customer._id) }, body: { name: 'Second Name' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(customer.save.mock.calls.length, 1)
    assert.equal(customer.pending_update.name, 'Second Name')
  })
})

describe('getAgentCustomersList approval flag', () => {
  afterEach(() => jest.restoreAllMocks())

  it('marks a legacy customer with no status or is_approved as approved, and a pending one as not', async () => {
    const agentId = new mongoose.Types.ObjectId()
    const bankId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: agentId, bank_id: bankId, user_id: 'u1' }))
    jest.spyOn(Customer, 'find').mockImplementation(() => chain([
      { _id: new mongoose.Types.ObjectId(), name: 'Legacy' },
      { _id: new mongoose.Types.ObjectId(), name: 'Pending', status: 'P' },
      { _id: new mongoose.Types.ObjectId(), name: 'Legacy Pending', is_approved: false },
    ]))
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
    jest.spyOn(CustomerScheme, 'find').mockImplementation(() => ({ populate: () => chain([]) }))
    jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Transaction, 'aggregate').mockImplementation(async () => [])
    jest.spyOn(CustomerScheme, 'aggregate').mockResolvedValue([])
    jest.spyOn(Customer, 'aggregate').mockResolvedValue([])

    const res = createMockRes()
    await getAgentCustomersList({ auth: { sub: 'u1' } }, res)

    const approval = Object.fromEntries(res.body.customers.map((c) => [c.name, c.isApproved]))
    assert.deepEqual(approval, { Legacy: true, Pending: false, 'Legacy Pending': false })
    const status = Object.fromEntries(res.body.customers.map((c) => [c.name, c.status]))
    assert.deepEqual(status, { Legacy: 'A', Pending: 'P', 'Legacy Pending': 'P' })
  })
})
