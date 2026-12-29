import { jest, describe, it, expect, beforeAll, afterAll, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { rejectCancellation } from '../controllers/bank.transactions.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Transaction } from '../models/Transaction.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { createMockRes } from './helpers.js'

let replSet
beforeAll(async () => { replSet = await startReplSet() }, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => jest.restoreAllMocks())

// Inserts one pending transaction and a bank that owns it; returns the ids the reject-cancellation call needs.
async function setupPendingTransaction() {
  const userId = new mongoose.Types.ObjectId()
  const bankId = new mongoose.Types.ObjectId()
  const txId = new mongoose.Types.ObjectId()
  await Transaction.collection.insertOne({
    _id: txId, bank_id: bankId, agent_id: new mongoose.Types.ObjectId(), transaction_status: 'P', handover_status: 'pending',
    receipt_no: `REC-${txId}`, transact_type: 'D', transact_mode: 'C', transact_amt: mongoose.Types.Decimal128.fromString('50'),
    collect_date: new Date(),
  })
  jest.spyOn(Bank, 'findOne').mockReturnValue({ lean: async () => ({ _id: bankId, user_id: userId }) })
  return { userId, txId }
}

describe('keeping a receipt writes its audit row in the same transaction', () => {
  it('keeps the transaction and writes one audit row', async () => {
    const { userId, txId } = await setupPendingTransaction()
    const res = createMockRes()
    await rejectCancellation({ auth: { sub: userId.toString() }, params: { id: txId.toString() } }, res)

    assert.equal(res.statusCode, 200)
    const row = await Transaction.collection.findOne({ _id: txId })
    expect(row.transaction_status).toBe('A')
    expect(await AuditLog.countDocuments({ document_id: txId, new_value: 'A' })).toBe(1)
  })

  it('leaves the transaction pending when its audit row cannot be written', async () => {
    const { userId, txId } = await setupPendingTransaction()
    jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('audit store down'))
    const res = createMockRes()
    await rejectCancellation({ auth: { sub: userId.toString() }, params: { id: txId.toString() } }, res)

    expect(res.statusCode).toBe(500)
    const row = await Transaction.collection.findOne({ _id: txId })
    expect(row.transaction_status).toBe('P')
  })
})
