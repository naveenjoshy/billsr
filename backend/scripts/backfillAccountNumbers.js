// One-off: gives every customer without an account number a unique one (run before the schema rule is enforced).
import dotenv from 'dotenv'
import mongoose from 'mongoose'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Customer } from '../models/Customer.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(__dirname, '../.env.local') })
dotenv.config({ path: path.resolve(__dirname, '../.env') })

async function run() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB })

  const missing = await Customer.find({ $or: [{ account_no: null }, { account_no: '' }, { account_no: { $exists: false } }] })
    .sort({ 'audit_trail.created_at': 1, _id: 1 })
    .select('_id')
    .lean()

  // Continue after the highest numeric account number already in use (never below 1001)
  const existing = await Customer.find({ account_no: { $regex: /^\d+$/ } }).select('account_no').lean()
  let next = Math.max(1000, ...existing.map((c) => Number(c.account_no))) + 1

  for (const c of missing) {
    await Customer.updateOne({ _id: c._id }, { $set: { account_no: String(next++) } })
  }
  console.log(`Assigned account numbers to ${missing.length} customer(s).`)
  await mongoose.disconnect()
}

run().catch(async (err) => {
  console.error('Account number backfill failed:', err)
  await mongoose.disconnect()
  process.exit(1)
})
