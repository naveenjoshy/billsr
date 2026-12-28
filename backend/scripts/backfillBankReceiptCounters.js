// One-time for existing data: each bank's receipt counter starts after its highest existing receipt number, and
// the old receipt-number index (unique across all banks) is replaced by one unique per bank.
// Safe to run again. Run it after deploying the receipt change, before agents post transactions.
import fs from 'node:fs'
import mongoose from 'mongoose'
import dotenv from 'dotenv'
import { ReceiptCounter } from '../models/ReceiptCounter.js'
import { Transaction } from '../models/Transaction.js'

const envPath = fs.existsSync('.env.local') ? '.env.local' : fs.existsSync('backend/.env.local') ? 'backend/.env.local' : '.env'
dotenv.config({ path: envPath })

await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB })

// The last eight digits of a receipt number are its sequence.
const highest = await Transaction.aggregate([
  { $match: { receipt_no: { $regex: '\\d{8}$' } } },
  { $project: { bank_id: 1, seq: { $toInt: { $substrCP: ['$receipt_no', { $subtract: [{ $strLenCP: '$receipt_no' }, 8] }, 8] } } } },
  { $group: { _id: '$bank_id', max: { $max: '$seq' } } },
])
for (const { _id: bankId, max } of highest) {
  await ReceiptCounter.updateOne({ _id: `receipt:${bankId}` }, { $max: { seq: max } }, { upsert: true })
}

const indexes = await Transaction.collection.indexes()
if (indexes.some((i) => i.name === 'receipt_no_1')) await Transaction.collection.dropIndex('receipt_no_1')
await Transaction.init()

console.log(`Receipt counters set for ${highest.length} bank(s). Receipt number index is per bank.`)
await mongoose.disconnect()
