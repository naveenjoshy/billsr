import { describe, it, expect, beforeAll, afterAll, afterEach } from '@jest/globals'
import mongoose from 'mongoose'
import { updateAdminRecordStatus } from '../controllers/admin.records.controller.js'
import { updateProfile } from '../controllers/auth.controller.js'
import { listBankCustomers } from '../controllers/bank.customer.directory.controller.js'
import { toAuditEvent } from '../controllers/bank.common.js'
import { getMonthlyConsolidatedReport } from '../controllers/bank.reports.controller.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { checkAccountNo, dropLegacyAccountIndex } from '../utils/accountNo.js'
import { issueEmailVerificationToken } from '../utils/otp.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { createMockRes } from './helpers.js'

let replSet
beforeAll(async () => {
  process.env.JWT_SECRET ||= 'test-secret'
  replSet = await startReplSet()
  await Promise.all([Customer.init(), Transaction.init()])
}, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})))
})

const id = () => new mongoose.Types.ObjectId()

async function seed() {
  const owner = await User.create({ userID: 'BANKA', name: 'Owner', role: 'Bank', password_hash: 'x', email: 'bank@example.com' })
  const bank = await Bank.create({ bank_name: 'Bank A', user_id: owner._id, phone: '9000000000', address: 'Address', license_expiry: new Date('2030-01-01') })
  const agent = await Agent.create({ user_id: id(), bank_id: bank._id, phone_no: '9999999999', address: 'Address', cash_holding_days: 2, cash_holding_limit: 10000 })
  const customer = await Customer.create({ bank_id: bank._id, agent_id: agent._id, name: 'Shop One', shop_name: 'Shop', phone: '9888888888', account_no: '1001', status: 'A' })
  const scheme = await Scheme.create({ bank_id: bank._id, scheme_name: 'Daily', status: 'A' })
  return { owner, bank, agent, customer, scheme }
}

const entry = ({ bank, agent, customer, scheme }, n, type, amount, status = 'A') => Transaction.create({
  bank_id: bank._id, customer_id: customer._id, agent_id: agent._id, scheme_id: scheme._id,
  receipt_no: `REC-${n}`, client_tx_id: `client-${n}`, transact_type: type, transact_amt: amount, transaction_status: status,
  collect_date: new Date(`2026-01-0${n}T05:00:00Z`), balance_snapshot: { opening_bal: 0, new_balance: 0 },
})

describe('audit fixes', () => {
  it('refuses to cancel a deposit that a later withdrawal depends on, and changes nothing', async () => {
    const data = await seed()
    const deposit = await entry(data, 1, 'D', 500)
    const withdrawal = await entry(data, 2, 'W', 500)
    await Transaction.updateOne({ _id: withdrawal._id }, { balance_snapshot: { opening_bal: 500, new_balance: 0 } })
    const res = createMockRes()
    await updateAdminRecordStatus({ params: { kind: 'receipts', id: String(deposit._id) }, body: { status: 'C', reason: 'Wrong' }, auth: { sub: String(id()) } }, res)

    expect(res.statusCode).toBe(409)
    expect((await Transaction.findById(deposit._id).lean()).transaction_status).toBe('A')
  })

  it('lets a deposit be cancelled when a later withdrawal was already uncovered before', async () => {
    const data = await seed()
    const deposit = await entry(data, 1, 'D', 100)
    // Old data: the withdrawal is bigger than the balance it was made from.
    await entry(data, 2, 'W', 500)
    const res = createMockRes()
    await updateAdminRecordStatus({ params: { kind: 'receipts', id: String(deposit._id) }, body: { status: 'C', reason: 'Wrong' }, auth: { sub: String(id()) } }, res)

    expect(res.statusCode).toBe(200)
  })

  it('says why a cancelled withdrawal cannot be restored', async () => {
    const data = await seed()
    const withdrawal = await entry(data, 1, 'W', 500, 'C')
    await Transaction.updateOne({ _id: withdrawal._id }, { balance_snapshot: { opening_bal: 500, new_balance: 0 } })
    const res = createMockRes()
    await updateAdminRecordStatus({ params: { kind: 'receipts', id: String(withdrawal._id) }, body: { status: 'A', reason: 'Undo' }, auth: { sub: String(id()) } }, res)

    expect(res.statusCode).toBe(409)
    expect(res.body.message).toBe('There is not enough balance to restore this withdrawal.')
  })

  it('counts a receipt waiting for cancellation in the monthly report', async () => {
    const data = await seed()
    await entry(data, 1, 'D', 100)
    await entry(data, 2, 'D', 40, 'P')
    await entry(data, 3, 'D', 7, 'C')
    const res = createMockRes()
    await getMonthlyConsolidatedReport({ auth: { sub: String(data.owner._id) }, query: { month: '2026-01' } }, res)

    expect(res.body.grandTotal).toBe(140)
  })

  it('lets two banks use one account number, after dropping the old all-banks index', async () => {
    const data = await seed()
    await Customer.collection.createIndex({ account_no: 1 }, { unique: true, name: 'account_no_1' })
    await dropLegacyAccountIndex()
    const otherBank = id()

    await expect(checkAccountNo('1001', { bankId: otherBank, customerId: id() })).resolves.toEqual({ value: '1001' })
    await Customer.create({ bank_id: otherBank, agent_id: id(), name: 'Two', account_no: '1001', phone: '9', status: 'A' })
    const sameBank = await checkAccountNo('1001', { bankId: data.bank._id, customerId: id() })
    expect(sameBank.error.status).toBe(409)
    await expect(Customer.create({ bank_id: data.bank._id, agent_id: data.agent._id, name: 'Dup', account_no: '1001', phone: '9', status: 'A' })).rejects.toThrow(/E11000/)
  })

  it('keeps the pending filter when the bank searches inside it', async () => {
    const data = await seed()
    await Customer.updateOne({ _id: data.customer._id }, { approval_status: 'APPROVED' })
    await Customer.create({ bank_id: data.bank._id, agent_id: data.agent._id, name: 'Shop Waiting', account_no: '1002', phone: '9', status: 'P' })
    const res = createMockRes()
    await listBankCustomers({ auth: { sub: String(data.owner._id) }, query: { approval: 'pending', search: 'Shop' } }, res)

    expect(res.body.customers.map((c) => c.name)).toEqual(['Shop Waiting'])
  })

  it('saves a new bank phone number', async () => {
    const { owner, bank } = await seed()
    const emailVerificationToken = issueEmailVerificationToken({ email: owner.email, purpose: 'user_email_change', requestedBy: String(owner._id) })
    const res = createMockRes()
    await updateProfile({ auth: { sub: String(owner._id) }, body: { name: 'Owner', email: owner.email, phone: '9123456789', emailVerificationToken } }, res)

    expect(res.body.user.phone).toBe('9123456789')
    expect((await Bank.findById(bank._id).lean()).phone).toBe('9123456789')
  })

  it('labels audit rows the same way on the bank and admin screens', () => {
    const type = (description) => toAuditEvent({ _id: id(), description, updated_date: new Date() }).type
    expect(type('Agent Ravi suspended by bank')).toBe('danger')
    expect(type('Scheme "RD" deleted by bank administrator')).toBe('danger')
    expect(type('Cash handover confirmed for agent Ravi')).toBe('settlement')
    expect(type('Agent requested transaction cancellation')).toBe('warning')
    expect(type('Route "A" created')).toBe('info')
    expect(type('Bank approved onboarding for "Clock House"')).toBe('info')
    expect(type('Bank approved onboarding for "Warner Stores"')).toBe('info')
    expect(type('Bank approved onboarding for "Lock Stock Traders"')).toBe('info')
  })
})
