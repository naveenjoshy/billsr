import { jest, describe, it, beforeAll, afterAll, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import '../models/User.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Transaction } from '../models/Transaction.js'
import { createMockRes } from './helpers.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

const emitToAgent = jest.fn()
const emitToBank = jest.fn()
jest.unstable_mockModule('../realtime/socket.js', () => ({ emitToAgent, emitToBank }))
const { updateBankCustomer, setBankCustomerStatus } = await import('../controllers/bank.customer.edits.controller.js')

let replSet
beforeAll(async () => {
  replSet = await startReplSet()
}, 120000)
afterAll(async () => {
  await stopReplSet(replSet)
})
afterEach(async () => {
  jest.restoreAllMocks()
  await Promise.all([Customer.deleteMany({}), CustomerScheme.deleteMany({}), Transaction.deleteMany({}), AuditLog.deleteMany({})])
})

// One bank admin, one customer enrolled in two schemes (S1 kept, S2 to be dropped).
async function setup({ withTransactionOnS2 = false } = {}) {
  const userId = new mongoose.Types.ObjectId()
  const bankId = new mongoose.Types.ObjectId()
  const agentId = new mongoose.Types.ObjectId()
  const s1 = new mongoose.Types.ObjectId()
  const s2 = new mongoose.Types.ObjectId()
  await mongoose.connection.collection('banks').insertOne({
    _id: bankId, user_id: userId, bank_name: 'Test Bank', address: 'Main St', phone: '100',
    license_expiry: new Date(Date.now() + 86400e3),
  })
  const customer = await Customer.create({
    agent_id: agentId, bank_id: bankId, account_no: `ACC-${Date.now()}`, name: 'Old Name', phone: '555', shop_name: 'Shop',
  })
  await CustomerScheme.create([
    { customer_id: customer._id, scheme_id: s1, scheme_opening_amount: 0, remittance_periodicity: 'D' },
    { customer_id: customer._id, scheme_id: s2, scheme_opening_amount: 0, remittance_periodicity: 'D' },
  ])
  if (withTransactionOnS2) {
    await Transaction.collection.insertOne({
      bank_id: bankId, customer_id: customer._id, agent_id: agentId, scheme_id: s2,
      transact_amt: 100, transact_type: 'D', transact_mode: 'C', transaction_status: 'A',
      collect_date: new Date(), receipt_no: `REC-${customer._id}`, balance_snapshot: { opening_bal: 0, new_balance: 100 },
    })
  }
  const req = {
    auth: { sub: String(userId) },
    params: { id: String(customer._id) },
    body: { name: 'New Name', enrolledSchemeIds: [String(s1)] },
  }
  return { req, customer, s2 }
}

describe('updateBankCustomer against a real MongoDB replica set', () => {
  it('drops a scheme with no transactions and replies only after the write commits', async () => {
    const { req, customer, s2 } = await setup()
    const res = createMockRes()

    await updateBankCustomer(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.customer.name, 'New Name')
    assert.equal(await CustomerScheme.countDocuments({ customer_id: customer._id, scheme_id: s2 }), 0)
  })

  it('keeps a scheme that already has transactions', async () => {
    const { req, customer, s2 } = await setup({ withTransactionOnS2: true })
    const res = createMockRes()

    await updateBankCustomer(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(await CustomerScheme.countDocuments({ customer_id: customer._id, scheme_id: s2 }), 1)
    // The log and the reply say what really happened.
    const log = await AuditLog.findOne({ changed_field: 'master_profile' }).lean()
    assert.ok(log.new_value.enrolledSchemeIds.includes(String(s2)))
    assert.match(res.body.notice, /receipts exist/)
  })

  it('refuses to empty a shop name, and changes nothing', async () => {
    const { req, customer } = await setup()
    req.body = { name: 'New Name', shopName: '  ' }
    const res = createMockRes()

    await updateBankCustomer(req, res)

    assert.equal(res.statusCode, 400)
    assert.equal((await Customer.findById(customer._id).lean()).name, 'Old Name')
  })

  it('rolls back the scheme drop when the customer save fails, and sends an error', async () => {
    const { req, customer, s2 } = await setup()
    jest.spyOn(Customer.prototype, 'save').mockRejectedValueOnce(new Error('disk full'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = createMockRes()

    await updateBankCustomer(req, res)

    assert.equal(res.statusCode, 500)
    assert.equal(await CustomerScheme.countDocuments({ customer_id: customer._id, scheme_id: s2 }), 1)
    const stored = await Customer.findById(customer._id).lean()
    assert.equal(stored.name, 'Old Name')
  })

  it('tells both agents and the bank when a customer is moved, and the agent when deactivated', async () => {
    const { req, customer } = await setup()
    const agentUserId = new mongoose.Types.ObjectId()
    const targetId = new mongoose.Types.ObjectId()
    await mongoose.connection.collection('users').insertOne({ _id: agentUserId, userID: 'MOVE', email: 'move@example.com', is_active: true })
    await mongoose.connection.collection('agents').insertOne({ _id: targetId, user_id: agentUserId, bank_id: customer.bank_id })
    req.body = { agentId: String(targetId) }
    emitToAgent.mockClear()
    emitToBank.mockClear()

    await updateBankCustomer(req, createMockRes())

    // Joined to a string: arrays recorded by a jest mock come from another realm and fail deepStrictEqual.
    assert.equal(
      emitToAgent.mock.calls.map(([id, event]) => `${id} ${event}`).join(),
      `${customer.agent_id} customer:updated,${targetId} customer:updated`,
    )
    assert.equal(emitToBank.mock.calls[0][1], 'customer:updated')

    await Customer.updateOne({ _id: customer._id }, { $set: { status: 'A' } })
    emitToAgent.mockClear()
    req.body = { status: 'I' }
    const res = createMockRes()
    await setBankCustomerStatus(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(String(emitToAgent.mock.calls[0][0]), String(targetId))
    assert.equal(emitToAgent.mock.calls[0][2].status, 'I')
  })

  it('refuses to move a customer to a suspended agent', async () => {
    const { req, customer } = await setup()
    const agentUserId = new mongoose.Types.ObjectId()
    const suspendedId = new mongoose.Types.ObjectId()
    await mongoose.connection.collection('users').insertOne({ _id: agentUserId, userID: 'SUSP', email: 'susp@example.com', is_active: false })
    await mongoose.connection.collection('agents').insertOne({ _id: suspendedId, user_id: agentUserId, bank_id: customer.bank_id })
    req.body = { agentId: String(suspendedId) }
    const res = createMockRes()

    await updateBankCustomer(req, res)

    assert.equal(res.statusCode, 400)
    assert.equal(String((await Customer.findById(customer._id).lean()).agent_id), String(customer.agent_id))
  })
})
