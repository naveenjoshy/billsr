import { jest, describe, it, beforeAll, afterAll, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { getDashboard } from '../controllers/bank.dashboard.controller.js'
import { Transaction } from '../models/Transaction.js'
import { createMockRes } from './helpers.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

let replSet
beforeAll(async () => {
  replSet = await startReplSet()
}, 120000)
afterAll(async () => {
  await stopReplSet(replSet)
})
afterEach(async () => {
  jest.restoreAllMocks()
  await Transaction.deleteMany({})
})

describe('getDashboard against a real MongoDB replica set', () => {
  it('returns the bank owner, bank status and today\'s deposit totals', async () => {
    const userId = new mongoose.Types.ObjectId()
    const bankId = new mongoose.Types.ObjectId()
    const agentId = new mongoose.Types.ObjectId()
    const agentUserId = new mongoose.Types.ObjectId()
    await mongoose.connection.collection('users').insertMany([
      { _id: userId, userID: 'BANK01', name: 'Bank Admin', role: 'Bank' },
      { _id: agentUserId, userID: 'AG01', name: 'Field Agent', role: 'Agent' },
    ])
    await mongoose.connection.collection('banks').insertOne({
      _id: bankId, user_id: userId, bank_name: 'Test Bank', address: 'Main St', phone: '100',
      designation: 'Manager', license_expiry: new Date(Date.now() + 90 * 86400e3),
    })
    await mongoose.connection.collection('agents').insertOne({
      _id: agentId, user_id: agentUserId, bank_id: bankId, phone_no: '999', cash_holding_limit: 5000, cash_holding_days: 2,
    })
    await Transaction.collection.insertOne({
      bank_id: bankId, customer_id: new mongoose.Types.ObjectId(), agent_id: agentId, scheme_id: new mongoose.Types.ObjectId(),
      transact_amt: 100, transact_type: 'D', transact_mode: 'C', transaction_status: 'A',
      collect_date: new Date(), receipt_no: `DASH-${bankId}`, balance_snapshot: { opening_bal: 0, new_balance: 100 },
    })

    const res = createMockRes()
    await getDashboard({ auth: { sub: String(userId) }, query: {} }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.user.name, 'Bank Admin')
    assert.equal(res.body.bank.name, 'Test Bank')
    assert.equal(res.body.kpis.deposits, 100)
    assert.equal(res.body.kpis.transactionCount, 1)
  })
})
