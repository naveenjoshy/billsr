import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { getGlobalAuditLogs } from '../controllers/admin.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'

const chain = (result) => ({ sort() { return this }, limit() { return this }, populate() { return this }, select() { return this }, lean: async () => result })

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
  }
}

describe('global audit log search for a whole bank', () => {
  afterEach(() => jest.restoreAllMocks())

  it('finds bank transactions by bank_id instead of loading every transaction id first', async () => {
    const bankId = new mongoose.Types.ObjectId()
    jest.spyOn(Bank, 'findById').mockImplementation(() => chain({ _id: bankId, user_id: new mongoose.Types.ObjectId() }))
    jest.spyOn(Bank, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Agent, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Customer, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
    const txFind = jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
    const auditFind = jest.spyOn(AuditLog, 'find').mockImplementation(() => chain([]))

    const res = createMockRes()
    await getGlobalAuditLogs({ query: { bankId: String(bankId) } }, res)

    assert.equal(res.statusCode, 200)
    // Only the transaction rows query runs; no query collects every transaction id for the bank.
    assert.equal(txFind.mock.calls.length, 1)
    const bankClause = txFind.mock.calls[0][0].$and.find((c) => c.bank_id)
    assert.equal(String(bankClause.bank_id), String(bankId))

    const auditOr = auditFind.mock.calls[0][0].$and.flatMap((c) => c.$or ?? [])
    const txClause = auditOr.find((clause) => clause.collection_name === 'transactions')
    assert.equal(String(txClause.bank_id), String(bankId))
    assert.equal(txClause.document_id, undefined)
  })

  it('loads only the banks, agents and customers that the audit rows point to', async () => {
    const bankId = new mongoose.Types.ObjectId()
    const agentId = new mongoose.Types.ObjectId()
    const customerId = new mongoose.Types.ObjectId()
    jest.spyOn(Bank, 'findById').mockImplementation(() => chain({ _id: bankId, user_id: new mongoose.Types.ObjectId() }))
    const bankFind = jest.spyOn(Bank, 'find').mockImplementation(() => chain([]))
    const agentFind = jest.spyOn(Agent, 'find').mockImplementation(() => chain([]))
    const customerFind = jest.spyOn(Customer, 'find').mockImplementation(() =>
      chain([{ _id: customerId, bank_id: bankId, agent_id: agentId, name: 'Kiran Mart' }]))
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
    jest.spyOn(AuditLog, 'find').mockImplementation(() => chain([
      { collection_name: 'customers', document_id: customerId, description: 'Profile updated', updated_by: null },
    ]))

    const res = createMockRes()
    await getGlobalAuditLogs({ query: {} }, res)

    assert.equal(res.statusCode, 200)
    // The row still shows the customer name, now that only that customer was loaded.
    const row = res.body.events.find((e) => e.scope === 'CUSTOMERS')
    assert.equal(row.customerName, 'Kiran Mart')
    // Each lookup is filtered: none of them reads the whole collection.
    const customerFilter = customerFind.mock.calls[0][0]
    assert.deepEqual(customerFilter._id.$in.map(String), [String(customerId)])
    for (const spy of [bankFind, agentFind]) {
      for (const call of spy.mock.calls) assert.ok(Object.keys(call[0]).length > 0, 'lookup must have a filter')
    }
    for (const call of customerFind.mock.calls) assert.ok(Object.keys(call[0]).length > 0, 'lookup must have a filter')
  })

  it('searches every matching row in the database, so an old match is not dropped', async () => {
    const customerId = new mongoose.Types.ObjectId()
    jest.spyOn(User, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Bank, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Agent, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Customer, 'find').mockImplementation(() => chain([{ _id: customerId, name: 'Kiran Mart' }]))
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
    const auditFind = jest.spyOn(AuditLog, 'find').mockImplementation(() => chain([]))

    const res = createMockRes()
    await getGlobalAuditLogs({ query: { search: 'kiran' } }, res)

    assert.equal(res.statusCode, 200)
    const auditOr = auditFind.mock.calls[0][0].$and.flatMap((c) => c.$or ?? [])
    const customerClause = auditOr.find((c) => c.collection_name === 'customers')
    assert.deepEqual(customerClause.document_id.$in.map(String), [String(customerId)])
  })

  it('filters event type in the database, so every row of that type is found', async () => {
    jest.spyOn(User, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Bank, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Agent, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Customer, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
    const txFind = jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
    const auditFind = jest.spyOn(AuditLog, 'find').mockImplementation(() => chain([]))

    const res = createMockRes()
    await getGlobalAuditLogs({ query: { type: 'danger' } }, res)

    assert.equal(res.statusCode, 200)
    const auditClauses = auditFind.mock.calls[0][0].$and
    assert.ok(auditClauses.some((c) => c.$and && c.$and.some((x) => x.description?.source?.includes('suspend'))))
    assert.ok(txFind.mock.calls[0][0].$and.some((c) => c.transaction_status === 'C'))
  })
})
