import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { ReceiptCounter } from '../models/ReceiptCounter.js'
import { Transaction } from '../models/Transaction.js'
import { dropLegacyReceiptIndex, nextReceiptSequence } from '../utils/receipt.js'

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

  it('a bank without a counter starts after the receipts it already issued', async () => {
    const bankId = new mongoose.Types.ObjectId()
    await Transaction.collection.insertMany([
      { bank_id: bankId, receipt_no: 'REC-01012026120' + '0JEN00000003' },
      { bank_id: bankId, receipt_no: 'REC-01012026120' + '1JEN00000009' },
    ])
    expect(await nextIn(bankId)).toBe(10)
    expect(await nextIn(bankId)).toBe(11)
  })

  it('dropLegacyReceiptIndex removes the old all-banks index and keeps the per-bank one', async () => {
    await Transaction.collection.deleteMany({})
    await Transaction.collection.createIndex({ receipt_no: 1 }, { unique: true, name: 'receipt_no_1' })
    await dropLegacyReceiptIndex()
    const names = (await Transaction.collection.indexes()).map((i) => i.name)
    expect(names).not.toContain('receipt_no_1')
    expect(names).toContain('bank_id_1_receipt_no_1')
  })
})
