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
import { createMockRes, chain } from './helpers.js'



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

  it('builds the right database filter for every event type', async () => {
    const WARN = 'breach|warn|exceeded|cancellation'
    const DANGER = 'suspend|lock|drop|delete'
    const SETTLE = 'settle|deposit|payout'
    const runFor = async (type) => {
      jest.spyOn(User, 'find').mockImplementation(() => chain([]))
      jest.spyOn(Bank, 'find').mockImplementation(() => chain([]))
      jest.spyOn(Agent, 'find').mockImplementation(() => chain([]))
      jest.spyOn(Customer, 'find').mockImplementation(() => chain([]))
      jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
      const txFind = jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
      const auditFind = jest.spyOn(AuditLog, 'find').mockImplementation(() => chain([]))
      await getGlobalAuditLogs({ query: { type } }, createMockRes())
      const result = { auditAnd: auditFind.mock.calls[0][0].$and, txAnd: txFind.mock.calls[0][0].$and }
      jest.restoreAllMocks()
      return result
    }
    // A description clause written as: contains a word, and does not contain the listed words.
    const notWords = (clause) => clause.$not?.source
    const has = (clauses, source) => clauses.some((c) => c.description?.source === source)
    const allOf = (clauses, source) => clauses.some((c) => Array.isArray(c.$and) && c.$and.length === source.length && source.every((part, i) => {
      const cond = c.$and[i].description
      return part.not ? notWords(cond) === part.not : cond.source === part.has
    }))

    let r = await runFor('warning')
    assert.ok(has(r.auditAnd, WARN))
    assert.ok(r.txAnd.some((c) => c.transaction_status === 'P'))

    r = await runFor('danger')
    assert.ok(allOf(r.auditAnd, [{ not: WARN }, { has: DANGER }]))
    assert.ok(r.txAnd.some((c) => c.transaction_status === 'C'))

    r = await runFor('settlement')
    assert.ok(allOf(r.auditAnd, [{ not: WARN }, { not: DANGER }, { has: SETTLE }]))

    r = await runFor('info')
    assert.ok(allOf(r.auditAnd, [{ not: WARN }, { not: DANGER }, { not: SETTLE }]))

    r = await runFor('transaction')
    assert.ok(r.txAnd.some((c) => Array.isArray(c.transaction_status?.$nin) && c.transaction_status.$nin.includes('C') && c.transaction_status.$nin.includes('P')))
  })

  it('caps the agent and customer lookups a search makes at 500 ids each', async () => {
    jest.spyOn(User, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Bank, 'find').mockImplementation(() => chain([]))
    const agentQuery = chain([])
    const agentLimit = jest.spyOn(agentQuery, 'limit')
    jest.spyOn(Agent, 'find').mockImplementation(() => agentQuery)
    const customerQuery = chain([])
    const customerLimit = jest.spyOn(customerQuery, 'limit')
    jest.spyOn(Customer, 'find').mockImplementation(() => customerQuery)
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
    jest.spyOn(AuditLog, 'find').mockImplementation(() => chain([]))

    const res = createMockRes()
    await getGlobalAuditLogs({ query: { search: 'a' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(agentLimit.mock.calls[0][0], 500)
    assert.equal(customerLimit.mock.calls[0][0], 500)
  })
})
