import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { listAdminRecords, updateAdminRecordStatus } from '../controllers/admin.records.controller.js'
import { createMockRes } from './helpers.js'
import { istDayKey } from '../utils/istDay.js'

// Real replica set: balance recalculation and audit rows are checked in the database.
let replSet
beforeAll(async () => {
  replSet = await startReplSet()
  await Promise.all([Bank.init(), Customer.init(), Transaction.init(), AuditLog.init(), Agent.init(), User.init(), Scheme.init()])
}, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(async () => { jest.restoreAllMocks() })
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})))
})

const admin = new mongoose.Types.ObjectId()

async function seed() {
  const bank = await Bank.create({ bank_name: 'Test Bank', user_id: new mongoose.Types.ObjectId(), phone: '9000000000', address: 'Test address', license_expiry: new Date('2030-01-01') })
  const agentUser = await User.create({ userID: 'AGT1', name: 'Agent One', role: 'Agent', password_hash: 'x', email: 'a1@example.com' })
  const agent = await Agent.create({ user_id: agentUser._id, bank_id: bank._id, phone_no: '9999999999', address: 'Agent address', cash_holding_days: 2, cash_holding_limit: 10000 })
  const customer = await Customer.create({ bank_id: bank._id, agent_id: agent._id, name: 'Shop One', shop_name: 'Shop', phone: '9888888888', account_no: 'ACC1', status: 'A' })
  const scheme = await Scheme.create({ bank_id: bank._id, scheme_name: 'Daily', status: 'A' })
  const base = { bank_id: bank._id, customer_id: customer._id, agent_id: agent._id, scheme_id: scheme._id, transact_mode: 'C' }
  const first = await Transaction.create({ ...base, receipt_no: 'REC-DAY1', client_tx_id: 'client-day1', transact_type: 'D', transact_amt: 100, collect_date: new Date('2026-01-01T05:00:00Z'), transaction_status: 'A', balance_snapshot: { opening_bal: 0, new_balance: 100 } })
  const second = await Transaction.create({ ...base, receipt_no: 'REC-DAY2', client_tx_id: 'client-day2', transact_type: 'D', transact_amt: 50, collect_date: new Date('2026-01-02T05:00:00Z'), transaction_status: 'A', balance_snapshot: { opening_bal: 100, new_balance: 150 } })
  return { bank, agent, agentUser, customer, first, second }
}

const callUpdate = async (kind, id, body) => {
  const res = createMockRes()
  await updateAdminRecordStatus({ params: { kind, id: String(id) }, body, auth: { sub: String(admin) } }, res)
  return res
}

describe('admin record status', () => {
  it('cancelling a receipt recalculates later balances, and restoring it brings them back', async () => {
    const { first, second } = await seed()

    let res = await callUpdate('receipts', first._id, { status: 'C', reason: 'Duplicate entry' })
    assert.equal(res.statusCode, 200)
    assert.equal((await Transaction.findById(second._id).lean()).balance_snapshot.new_balance.toString(), '50')

    res = await callUpdate('receipts', first._id, { status: 'A', reason: 'Entry was valid' })
    assert.equal(res.statusCode, 200)
    const restored = await Transaction.findById(first._id).lean()
    assert.equal(restored.transaction_status, 'A')
    assert.equal(restored.balance_snapshot.new_balance.toString(), '100')
    assert.equal((await Transaction.findById(second._id).lean()).balance_snapshot.new_balance.toString(), '150')
  })

  it('records who changed a receipt, from and to which status, and why', async () => {
    const { first } = await seed()
    await callUpdate('receipts', first._id, { status: 'C', reason: 'Duplicate entry' })
    const row = await AuditLog.findOne({ document_id: first._id, changed_field: 'transaction_status' }).lean()
    assert.equal(row.previous_value, 'A')
    assert.equal(row.new_value, 'C')
    assert.match(row.description, /Duplicate entry/)
    assert.equal(String(row.updated_by), String(admin))
  })

  it('rejects a change with no reason, and an unknown status', async () => {
    const { first } = await seed()
    assert.equal((await callUpdate('receipts', first._id, { status: 'C', reason: '  ' })).statusCode, 400)
    assert.equal((await callUpdate('receipts', first._id, { status: 'X', reason: 'why' })).statusCode, 400)
    assert.equal((await Transaction.findById(first._id).lean()).transaction_status, 'A')
  })

  it('returns 404 for a record that does not exist', async () => {
    await seed()
    assert.equal((await callUpdate('customers', new mongoose.Types.ObjectId(), { status: 'I', reason: 'x' })).statusCode, 404)
  })

  it('deactivating a customer stores the reason and writes an audit row', async () => {
    const { customer } = await seed()
    const res = await callUpdate('customers', customer._id, { status: 'I', reason: 'Closed shop' })
    assert.equal(res.statusCode, 200)
    const saved = await Customer.findById(customer._id).lean()
    assert.equal(saved.status, 'I')
    assert.equal(saved.deactivation_reason, 'Closed shop')
    const row = await AuditLog.findOne({ document_id: customer._id, collection_name: 'customers' }).lean()
    assert.equal(row.previous_value, 'A')
    assert.equal(row.new_value, 'I')
  })

  it('suspending an agent blocks the login account and marks the agent suspended', async () => {
    const { agent, agentUser } = await seed()
    const res = await callUpdate('agents', agent._id, { status: 'Suspended', reason: 'Cash shortfall' })
    assert.equal(res.statusCode, 200)
    assert.equal((await User.findById(agentUser._id).lean()).is_active, false)
    assert.equal((await Agent.findById(agent._id).lean()).status, 'Suspended')
    const row = await AuditLog.findOne({ document_id: agent._id, collection_name: 'agents' }).lean()
    assert.equal(row.previous_value, 'Active')
    assert.equal(row.new_value, 'Suspended')
    assert.match(row.description, /Cash shortfall/)
  })

  it('lists records only for the requested type and search text', async () => {
    await seed()
    const res = createMockRes()
    await listAdminRecords({ query: { kind: 'receipts', q: 'REC-DAY2' } }, res)
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body.records.map((r) => r.label.split(' ')[0]), ['REC-DAY2'])
  })

  it('filters by a day range in India time, and rejects a range that ends before it starts', async () => {
    await seed()
    const inRange = createMockRes()
    await listAdminRecords({ query: { kind: 'receipts', from: '2026-01-02', to: '2026-01-02' } }, inRange)
    assert.equal(inRange.statusCode, 200)
    assert.deepEqual(inRange.body.records.map((r) => r.label.split(' ')[0]), ['REC-DAY2'])

    const backwards = createMockRes()
    await listAdminRecords({ query: { kind: 'receipts', from: '2026-01-05', to: '2026-01-01' } }, backwards)
    assert.equal(backwards.statusCode, 400)
  })

  it('lists an agent created in range even when more than 100 agents exist', async () => {
    const bank = await Bank.create({ bank_name: 'Big Bank', user_id: new mongoose.Types.ObjectId(), phone: '9000000001', address: 'Big address', license_expiry: new Date('2030-01-01') })
    const older = await User.insertMany(Array.from({ length: 100 }, (_, i) => ({ userID: `OLD${i}`, name: `Old ${i}`, role: 'Agent', password_hash: 'x', email: `old${i}@example.com` })))
    await Agent.insertMany(older.map((u, i) => ({ user_id: u._id, bank_id: bank._id, phone_no: `7${100000000 + i}`, address: 'Old address', cash_holding_days: 2, cash_holding_limit: 10000, audit_trail: { created_at: new Date('2020-01-01') } })))
    const newUser = await User.create({ userID: 'NEW1', name: 'New Agent', role: 'Agent', password_hash: 'x', email: 'new1@example.com' })
    await Agent.create({ user_id: newUser._id, bank_id: bank._id, phone_no: '9999999999', address: 'New address', cash_holding_days: 2, cash_holding_limit: 10000 })

    const today = istDayKey(new Date())
    const res = createMockRes()
    await listAdminRecords({ query: { kind: 'agents', from: today, to: today } }, res)
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body.records.map((r) => r.detail), ['NEW1'])
  })

  it('will not activate a customer who is still waiting for bank approval', async () => {
    const { customer } = await seed()
    await Customer.updateOne({ _id: customer._id }, { status: 'P', is_approved: false })

    const res = await callUpdate('customers', customer._id, { status: 'A', reason: 'Approve it' })
    assert.equal(res.statusCode, 400)
    assert.equal((await Customer.findById(customer._id).lean()).status, 'P')
  })

  it('two suspends of the same agent at once write one change and one audit row', async () => {
    const { agent } = await seed()
    const [first, second] = await Promise.all([
      callUpdate('agents', agent._id, { status: 'Suspended', reason: 'Stop work' }),
      callUpdate('agents', agent._id, { status: 'Suspended', reason: 'Stop work' }),
    ])
    assert.deepEqual([first.statusCode, second.statusCode], [200, 200])
    assert.equal(await AuditLog.countDocuments({ collection_name: 'agents', document_id: agent._id }), 1)
    assert.equal((await User.findById(agent.user_id).lean()).is_active, false)
  })

  it('filters agents by search text and by status', async () => {
    const { bank } = await seed()
    const other = await User.create({ userID: 'AGT2', name: 'Agent Two', role: 'Agent', password_hash: 'x', email: 'a2@example.com' })
    await Agent.create({ user_id: other._id, bank_id: bank._id, phone_no: '9777777777', address: 'Two address', cash_holding_days: 2, cash_holding_limit: 10000 })
    await User.updateOne({ _id: other._id }, { is_active: false })

    const bySearch = createMockRes()
    await listAdminRecords({ query: { kind: 'agents', q: 'Agent Two' } }, bySearch)
    assert.deepEqual(bySearch.body.records.map((r) => r.detail), ['AGT2'])

    const suspended = createMockRes()
    await listAdminRecords({ query: { kind: 'agents', status: 'Suspended' } }, suspended)
    assert.deepEqual(suspended.body.records.map((r) => r.detail), ['AGT2'])

    const active = createMockRes()
    await listAdminRecords({ query: { kind: 'agents', status: 'Active' } }, active)
    assert.deepEqual(active.body.records.map((r) => r.detail), ['AGT1'])
  })

  it('with no filters, lists the newest 100 agents first', async () => {
    const bank = await Bank.create({ bank_name: 'Many Bank', user_id: new mongoose.Types.ObjectId(), phone: '9000000002', address: 'Many address', license_expiry: new Date('2030-01-01') })
    const users = await User.insertMany(Array.from({ length: 101 }, (_, i) => ({ userID: `U${i}`, name: `User ${i}`, role: 'Agent', password_hash: 'x', email: `u${i}@example.com` })))
    await Agent.insertMany(users.map((u, i) => ({ user_id: u._id, bank_id: bank._id, phone_no: `6${100000000 + i}`, address: 'Address', cash_holding_days: 2, cash_holding_limit: 10000, audit_trail: { created_at: new Date(2026, 0, 1 + i) } })))

    const res = createMockRes()
    await listAdminRecords({ query: { kind: 'agents' } }, res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.records.length, 100)
    assert.equal(res.body.records[0].detail, 'U100')
    assert.ok(!res.body.records.some((r) => r.detail === 'U0'))
  })

  it('changing a receipt inside a verified handover makes the bank verify the handover again', async () => {
    const { bank, agent, first } = await seed()
    const bankUser = new mongoose.Types.ObjectId()
    const handover = await mongoose.connection.collection('handovers').insertOne({ agent_id: agent._id, bank_id: bank._id, from_date: new Date('2026-01-01'), to_date: new Date('2026-01-01'), confirmed_by: bankUser, bank_verified: true, bank_verified_by: bankUser, bank_verified_at: new Date(), bank_comment: 'Checked' })
    await Transaction.updateOne({ _id: first._id }, { handover_status: 'handed_over', handover_id: handover.insertedId })

    const res = await callUpdate('receipts', first._id, { status: 'C', reason: 'Wrong amount' })
    assert.equal(res.statusCode, 200)
    const reopened = await mongoose.connection.collection('handovers').findOne({ _id: handover.insertedId })
    assert.equal(reopened.bank_verified, false)
    assert.equal(reopened.bank_verified_by, null)
    assert.equal(await AuditLog.countDocuments({ collection_name: 'handovers', document_id: handover.insertedId }), 1)
  })

  it('lists handovers and lets the admin set them to verified or pending', async () => {
    const { bank, agent } = await seed()
    const bankUser = new mongoose.Types.ObjectId()
    const { insertedId } = await mongoose.connection.collection('handovers').insertOne({ agent_id: agent._id, bank_id: bank._id, from_date: new Date('2026-01-01T05:00:00Z'), to_date: new Date('2026-01-01T05:00:00Z'), confirmed_by: bankUser, confirmed_at: new Date('2026-01-01T06:00:00Z'), bank_verified: true, bank_verified_by: bankUser, bank_verified_at: new Date(), bank_comment: 'Checked' })

    const listed = createMockRes()
    await listAdminRecords({ query: { kind: 'handovers', status: 'Verified' } }, listed)
    assert.equal(listed.statusCode, 200)
    assert.deepEqual(listed.body.records.map((r) => [r.detail, r.status]), [['Agent One', 'Verified']])

    const reopened = await callUpdate('handovers', insertedId, { status: 'Pending', reason: 'Recheck the cash' })
    assert.equal(reopened.statusCode, 200)
    assert.equal((await mongoose.connection.collection('handovers').findOne({ _id: insertedId })).bank_verified, false)

    const verified = await callUpdate('handovers', insertedId, { status: 'Verified', reason: 'Recheck done' })
    assert.equal(verified.statusCode, 200)
    assert.equal((await mongoose.connection.collection('handovers').findOne({ _id: insertedId })).bank_verified, true)
    assert.equal(await AuditLog.countDocuments({ collection_name: 'handovers', document_id: insertedId }), 2)
  })

  it('cancelling a receipt in a handover recalculates the handover totals', async () => {
    const { bank, agent, first, second } = await seed()
    const bankUser = new mongoose.Types.ObjectId()
    const { insertedId } = await mongoose.connection.collection('handovers').insertOne({ agent_id: agent._id, bank_id: bank._id, from_date: new Date('2026-01-01'), to_date: new Date('2026-01-02'), confirmed_by: bankUser, collected: { cash: 150, transfer: 0 }, payouts: { cash: 0, transfer: 0 }, cash_in_hand: 150, transaction_count: 2, bank_verified: true, bank_verified_by: bankUser, bank_verified_at: new Date() })
    await Transaction.updateMany({ _id: { $in: [first._id, second._id] } }, { handover_status: 'handed_over', handover_id: insertedId })

    const res = await callUpdate('receipts', first._id, { status: 'C', reason: 'Wrong amount' })
    assert.equal(res.statusCode, 200)
    const handover = await mongoose.connection.collection('handovers').findOne({ _id: insertedId })
    assert.equal(handover.cash_in_hand, 50)
    assert.equal(handover.transaction_count, 1)
    assert.equal(handover.collected.cash, 50)
    assert.equal(handover.bank_verified, false)

    const restored = await callUpdate('receipts', first._id, { status: 'A', reason: 'Entry was valid' })
    assert.equal(restored.statusCode, 200)
    const back = await mongoose.connection.collection('handovers').findOne({ _id: insertedId })
    assert.equal(back.cash_in_hand, 150)
    assert.equal(back.transaction_count, 2)
    assert.equal(back.collected.cash, 150)
  })

  it('lists a handover without the verified field under Pending', async () => {
    const { bank, agent } = await seed()
    await mongoose.connection.collection('handovers').insertOne({ agent_id: agent._id, bank_id: bank._id, from_date: new Date('2026-01-01'), to_date: new Date('2026-01-01'), confirmed_by: new mongoose.Types.ObjectId(), confirmed_at: new Date('2026-01-01T06:00:00Z') })

    const res = createMockRes()
    await listAdminRecords({ query: { kind: 'handovers', status: 'Pending' } }, res)
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body.records.map((r) => r.status), ['Pending'])
  })
})

