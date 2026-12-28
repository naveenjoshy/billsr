import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { ReceiptCounter } from '../models/ReceiptCounter.js'
import { Transaction } from '../models/Transaction.js'
import { nextReceiptSequence } from '../utils/receipt.js'

// Real replica set: the counter runs inside a transaction, and the index rule is enforced by the server.
let replSet
beforeAll(async () => {
  replSet = await startReplSet()
  await Promise.all([ReceiptCounter.init(), Transaction.init()]) // index builds block transaction writes
}, 120000)
afterAll(async () => { await stopReplSet(replSet) })

const nextIn = async (bankId) => {
  const session = await mongoose.startSession()
  try {
    return await session.withTransaction(() => nextReceiptSequence(session, bankId))
  } finally {
    await session.endSession()
  }
}

describe('receipt numbers per bank', () => {
  it('each bank counts its own receipts, starting from 1', async () => {
    const bankA = new mongoose.Types.ObjectId()
    const bankB = new mongoose.Types.ObjectId()
    expect(await nextIn(bankA)).toBe(1)
    expect(await nextIn(bankA)).toBe(2)
    expect(await nextIn(bankB)).toBe(1)
  })

  it('the same receipt number may exist in two banks, but not twice in one bank', async () => {
    const bankA = new mongoose.Types.ObjectId()
    const bankB = new mongoose.Types.ObjectId()
    await Transaction.collection.insertOne({ bank_id: bankA, receipt_no: 'REC-X00000001' })
    await Transaction.collection.insertOne({ bank_id: bankB, receipt_no: 'REC-X00000001' })
    await expect(Transaction.collection.insertOne({ bank_id: bankA, receipt_no: 'REC-X00000001' }))
      .rejects.toMatchObject({ code: 11000 })
  })
})
