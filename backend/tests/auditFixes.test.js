import { jest, describe, it, expect, beforeAll, afterAll, afterEach } from '@jest/globals'
import mongoose from 'mongoose'
import { reallocateAgentCustomers } from '../controllers/bank.agent.reallocation.controller.js'
import { getAgentHome } from '../controllers/agent.controller.js'
import { createAgentTransaction } from '../controllers/agent.transactions.controller.js'
import { createAgent } from '../controllers/bank.agents.controller.js'
import { onboardBank } from '../controllers/admin.banks.controller.js'
import { updateAdminRecordStatus } from '../controllers/admin.records.controller.js'
import { updateProfile } from '../controllers/auth.controller.js'
import { listBankCustomers } from '../controllers/bank.customer.directory.controller.js'
import { toAuditEvent } from '../controllers/bank.common.js'
import { getMonthlyConsolidatedReport } from '../controllers/bank.reports.controller.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Route } from '../models/Route.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { checkAccountNo, dropLegacyAccountIndex } from '../utils/accountNo.js'
import { issueEmailVerificationToken } from '../utils/otp.js'
import { buildCustomerStatement } from '../utils/statement.js'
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

  it('keeps a customer waiting for approval above an approved one earlier in the alphabet', async () => {
    const data = await seed()
    await Customer.create({ bank_id: data.bank._id, agent_id: data.agent._id, name: 'Zara', account_no: '1002', phone: '9', status: 'P' })
    const res = createMockRes()
    await listBankCustomers({ auth: { sub: String(data.owner._id) }, query: {} }, res)

    expect(res.body.customers.map((c) => c.name)).toEqual(['Zara', 'Shop One'])
  })

  it('saves a new bank phone number', async () => {
    const { owner, bank } = await seed()
    const emailVerificationToken = issueEmailVerificationToken({ email: owner.email, purpose: 'user_email_change', requestedBy: String(owner._id) })
    const res = createMockRes()
    await updateProfile({ auth: { sub: String(owner._id) }, body: { name: 'Owner', email: owner.email, phone: '9123456789', emailVerificationToken } }, res)

    expect(res.body.user.phone).toBe('9123456789')
    expect((await Bank.findById(bank._id).lean()).phone).toBe('9123456789')
  })

  it('records a bank profile change in the audit log', async () => {
    const { owner, bank } = await seed()
    const emailVerificationToken = issueEmailVerificationToken({ email: owner.email, purpose: 'user_email_change', requestedBy: String(owner._id) })
    const res = createMockRes()
    await updateProfile({ auth: { sub: String(owner._id) }, body: { name: 'Owner', email: owner.email, phone: '9123456780', emailVerificationToken } }, res)

    expect(res.statusCode).toBe(200)
    const row = await AuditLog.findOne({ document_id: bank._id, changed_field: 'profile' }).sort({ updated_date: -1 }).lean()
    expect(row.new_value.phone).toBe('9123456780')
  })

  it('accepts a collection the old agent saved before the customer was moved, and nothing later', async () => {
    const data = await seed()
    const { owner, bank, agent, customer, scheme } = data
    await Agent.updateOne({ _id: agent._id }, { receipt_code: 'AAA' })
    const next = await Agent.create({ user_id: id(), bank_id: bank._id, phone_no: '9999999998', address: 'Address', cash_holding_days: 2, cash_holding_limit: 10000 })
    await CustomerScheme.create({ customer_id: customer._id, scheme_id: scheme._id, scheme_opening_amount: 0, monthly_target: 1, remittance_periodicity: 'D' })
    const route = await Route.create({ agent_id: agent._id, bank_id: bank._id, name: 'North', customer_ids: [customer._id] })
    const collectedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString()

    const move = (body) => {
      const res = createMockRes()
      return reallocateAgentCustomers({ auth: { sub: String(owner._id) }, body: { sourceAgentId: String(agent._id), targetAgentId: String(next._id), ...body } }, res).then(() => res)
    }
    expect((await move({ customerIds: [] })).statusCode).toBe(400)
    expect((await move({})).statusCode).toBe(200)
    expect((await Route.findById(route._id).lean()).customer_ids).toHaveLength(0)

    const upload = async (clientTxId, transactTime) => {
      const res = createMockRes()
      await createAgentTransaction({ auth: { sub: String(agent.user_id) }, body: { customerId: String(customer._id), schemeId: String(scheme._id), amount: 500, clientTxId, transactTime } }, res)
      return res
    }
    expect((await upload('before-move', collectedAt)).statusCode).toBe(201)
    expect((await upload('after-move', new Date().toISOString())).statusCode).toBe(404)
  })

  it('starts a monthly-reset scheme again at zero inside a statement of several months', async () => {
    const data = await seed()
    await Scheme.updateOne({ _id: data.scheme._id }, { reset_opening_monthly: true })
    const post = (n, date, amount) => Transaction.create({
      bank_id: data.bank._id, customer_id: data.customer._id, agent_id: data.agent._id, scheme_id: data.scheme._id,
      receipt_no: `REC-${n}`, client_tx_id: `client-${n}`, transact_type: 'D', transact_amt: amount, transaction_status: 'A',
      collect_date: new Date(date), balance_snapshot: { opening_bal: 0, new_balance: amount },
    })
    await post(1, '2026-01-10T05:00:00Z', 500)
    await post(2, '2026-02-10T05:00:00Z', 200)

    const year = await buildCustomerStatement({ customerId: data.customer._id, start: new Date('2026-01-01'), end: new Date('2026-02-28') })
    expect(year.transactions.map((t) => t.runningBalance)).toEqual([500, 200])
    expect(year.summary.closingBalance).toBe(200)
    expect(year.summary.resetAmount).toBe(500)
    const march = await buildCustomerStatement({ customerId: data.customer._id, start: new Date('2026-03-01'), end: new Date('2026-03-31') })
    expect(march.openingBalance).toBe(0)
  })

  it('leaves no user or bank behind when the onboarding audit row fails', async () => {
    const actor = String(id())
    const user = { userID: 'NEWBANK', name: 'New', email: 'new@example.com', password: 'Secret#12345' }
    const emailVerificationToken = issueEmailVerificationToken({ email: user.email, purpose: 'bank_onboard', requestedBy: actor })
    jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('audit down'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = createMockRes()
    await onboardBank({ auth: { sub: actor }, onboarding: { user, bank: { bank_name: 'New Bank', address: 'A', phone: '9000000001', license_expiry: new Date('2030-01-01') }, emailVerificationToken } }, res)
    jest.restoreAllMocks()

    expect(res.statusCode).toBe(500)
    expect(await User.countDocuments({ userID: 'NEWBANK' })).toBe(0)
    expect(await Bank.countDocuments({ bank_name: 'New Bank' })).toBe(0)
  })

  it('leaves no login or agent behind when the new agent audit row fails', async () => {
    const { owner } = await seed()
    const actor = String(owner._id)
    const user = { userID: 'NEWAGENT', name: 'New', email: 'agent@example.com', password: 'Secret#12345' }
    const emailVerificationToken = issueEmailVerificationToken({ email: user.email, purpose: 'agent_onboard', requestedBy: actor })
    const agents = await Agent.countDocuments()
    jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('audit down'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = createMockRes()
    await createAgent({ auth: { sub: actor }, newAgent: { user, agent: { phone_no: '9000000002', address: 'A' }, emailVerificationToken } }, res)
    jest.restoreAllMocks()

    expect(res.statusCode).toBe(500)
    expect(await User.countDocuments({ userID: 'NEWAGENT' })).toBe(0)
    expect(await Agent.countDocuments()).toBe(agents)
  })

  it('sends the agent phone every entry of today, past 100', async () => {
    const data = await seed()
    await Promise.all(Array.from({ length: 101 }, (_, i) => Transaction.create({
      bank_id: data.bank._id, customer_id: id(), agent_id: data.agent._id, scheme_id: data.scheme._id,
      receipt_no: `TODAY-${i}`, client_tx_id: `today-${i}`, transact_type: 'D', transact_amt: 1,
      transaction_status: 'A', collect_date: new Date(), balance_snapshot: { opening_bal: 0, new_balance: 1 },
    })))
    const res = createMockRes()
    await getAgentHome({ auth: { sub: String(data.agent.user_id) } }, res)

    expect(res.body.todayTransactions).toHaveLength(101)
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
