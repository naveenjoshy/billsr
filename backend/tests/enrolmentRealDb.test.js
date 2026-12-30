import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { createMockRes } from './helpers.js'
import { createAgentTransaction } from '../controllers/agent.transactions.controller.js'
import { updateAgentCustomer } from '../controllers/agent.customers.controller.js'
import { setBankCustomerStatus, updateBankCustomer } from '../controllers/bank.customer.edits.controller.js'
import { updateAdminRecordStatus } from '../controllers/admin.records.controller.js'
import { listAvailableMonths } from '../controllers/bank.reports.controller.js'
import { enrolledSchemeView } from '../utils/enrolment.js'
import { approveCustomerUpdate } from '../controllers/bank.customer.approvals.controller.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { withTxLock } from '../utils/txLock.js'

let replSet
beforeAll(async () => {
  replSet = await startReplSet()
  for (const model of Object.values(mongoose.models)) await model.init()
}, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => jest.restoreAllMocks())

const id = () => new mongoose.Types.ObjectId()
const bank = { _id: id(), user_id: id(), license_expiry: new Date(Date.now() + 1e10), compliance_status: { account_status: 'Active' } }
const agent = { _id: id(), user_id: id(), bank_id: bank._id, receipt_code: 'AB' }
beforeAll(async () => {
  await Bank.collection.insertOne(bank)
  await Agent.collection.insertOne(agent)
})

async function setup(customerFields = {}) {
  const keep = id(), drop = id(), customerId = id()
  await Scheme.collection.insertMany([keep, drop].map((_id) => ({ _id, bank_id: bank._id, status: 'A', scheme_name: String(_id), permitted_operation: 'B' })))
  await Customer.collection.insertOne({
    _id: customerId, bank_id: bank._id, agent_id: agent._id, name: 'C', phone: '9876543210', shop_name: 'S', address: 'A', type: 'R',
    status: 'A', account_no: String(customerId), audit_trail: {}, ...customerFields,
  })
  await CustomerScheme.collection.insertMany([keep, drop].map((schemeId) => ({
    customer_id: customerId, scheme_id: schemeId, scheme_opening_amount: mongoose.Types.Decimal128.fromString('0'),
    monthly_target: mongoose.Types.Decimal128.fromString('5000'), remittance_periodicity: 'D',
  })))
  return { keep: String(keep), drop: String(drop), customerId: String(customerId) }
}

const call = async (handler, sub, params, body) => {
  const res = createMockRes()
  await handler({ auth: { sub: String(sub) }, params, body, query: {}, headers: {} }, res)
  return res
}
const collect = (c) => call(createAgentTransaction, agent.user_id, {}, { customerId: c.customerId, schemeId: c.drop, amount: 100 })

it('refuses a collection when the scheme was removed while it waited to be saved', async () => {
  const c = await setup()
  let pending
  // Holding the balance lock stops the collection after its first enrolment check.
  await withTxLock(`${c.customerId}_${c.drop}`, async () => {
    pending = collect(c)
    await new Promise((resolve) => setTimeout(resolve, 400))
    await CustomerScheme.deleteOne({ customer_id: c.customerId, scheme_id: c.drop })
  })
  const res = await pending
  assert.equal(res.statusCode, 400)
  assert.match(res.body.message, /just removed/)
  assert.equal(await Transaction.countDocuments({ customer_id: c.customerId }), 0)
})

it('never leaves money on a removed scheme when the bank changes schemes at the same moment', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  for (let i = 0; i < 20; i++) {
    const approving = i % 2 === 0
    const c = await setup()
    if (approving) await Customer.collection.updateOne({ account_no: c.customerId }, { $set: { pending_update: { enrolledSchemeIds: [c.keep] } } })
    const edit = () => approving
      ? call(approveCustomerUpdate, bank.user_id, { id: c.customerId }, {})
      : call(updateBankCustomer, bank.user_id, { id: c.customerId }, { enrolledSchemeIds: [c.keep] })
    const [, edited] = await Promise.all([new Promise((resolve) => setTimeout(resolve, i)).then(() => collect(c)), edit()])
    assert.equal(edited.statusCode, 200, edited.body?.message)
    const saved = await Transaction.exists({ customer_id: c.customerId, scheme_id: c.drop })
    const enrolled = await CustomerScheme.exists({ customer_id: c.customerId, scheme_id: c.drop })
    assert.ok(!saved || enrolled)
  }
}, 60000)

it('switches only approved customers between active and deactivated', async () => {
  for (const status of ['P', 'R']) {
    const c = await setup({ status })
    const res = await call(setBankCustomerStatus, bank.user_id, { id: c.customerId }, { status: 'A' })
    assert.equal(res.statusCode, 409)
    assert.equal((await Customer.findById(c.customerId).lean()).status, status)
  }
  const c = await setup({ status: 'I' })
  assert.equal((await call(setBankCustomerStatus, bank.user_id, { id: c.customerId }, { status: 'A' })).statusCode, 200)
})

it('refuses a blank or zero monthly target, and ignores one already queued', async () => {
  const c = await setup()
  for (const [handler, sub] of [[updateAgentCustomer, agent.user_id], [updateBankCustomer, bank.user_id]]) {
    for (const target of ['', 0, -5]) {
      const res = await call(handler, sub, { id: c.customerId }, { enrolledSchemeIds: [c.keep], schemeTargets: { [c.keep]: target } })
      assert.equal(res.statusCode, 400)
    }
  }
  await Customer.collection.updateOne({ account_no: c.customerId }, { $set: { pending_update: { enrolledSchemeIds: [c.keep], schemeTargets: { [c.keep]: '' } } } })
  assert.equal((await call(approveCustomerUpdate, bank.user_id, { id: c.customerId }, {})).statusCode, 200)
  const kept = await CustomerScheme.findOne({ customer_id: c.customerId, scheme_id: c.keep }).lean()
  assert.equal(Number(kept.monthly_target), 5000)
})

it('refuses a withdrawal when the customer or scheme was switched off while it waited to be saved', async () => {
  for (const [switchOff, message] of [
    [(c) => Customer.updateOne({ _id: c.customerId }, { $set: { status: 'I' } }), /deactivated/],
    [(c) => Scheme.updateOne({ _id: c.drop }, { $set: { permitted_operation: 'S' } }), /Deposit Only/],
    [(c) => Scheme.updateOne({ _id: c.drop }, { $set: { status: 'S' } }), /inactive/],
  ]) {
    const c = await setup()
    let pending
    await withTxLock(`${c.customerId}_${c.drop}`, async () => {
      pending = call(createAgentTransaction, agent.user_id, {}, { customerId: c.customerId, schemeId: c.drop, amount: 100, type: 'W' })
      await new Promise((resolve) => setTimeout(resolve, 400))
      await switchOff(c)
    })
    const res = await pending
    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, message)
    assert.equal(await Transaction.countDocuments({ customer_id: c.customerId }), 0)
  }
})

it('does not let the admin approve a customer by way of Inactive', async () => {
  for (const status of ['P', 'R']) {
    const c = await setup({ status })
    for (const next of ['I', 'A']) {
      const res = await call(updateAdminRecordStatus, id(), { kind: 'customers', id: c.customerId }, { status: next, reason: 'x' })
      assert.equal(res.statusCode, 400)
    }
    assert.equal((await Customer.findById(c.customerId).lean()).status, status)
  }
})

it('shows the same target and balance for an enrolment that has none saved', () => {
  const view = enrolledSchemeView({ scheme_id: { _id: id(), default_monthly_target: 9000 } }, undefined)
  assert.equal(view.monthlyTarget, 9000)
  assert.equal(view.balance, 0)
})

it('lists a new month as soon as it has its first entry, despite the cache', async () => {
  const bankId = id()
  const add = (day, receipt) => Transaction.collection.insertOne({ bank_id: bankId, collect_date: day, receipt_no: receipt, transaction_status: 'A' })
  await add(new Date('2020-01-15T06:00:00Z'), 'M1')
  assert.equal((await listAvailableMonths(bankId)).length, 1)
  await add(new Date(), 'M2')
  assert.equal((await listAvailableMonths(bankId)).length, 2)
})
