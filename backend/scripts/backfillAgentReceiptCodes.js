// One-time for existing data: gives every agent without a receipt code a unique one, and starts the receipt counter.
// Safe to run again. Run it once after deploying the receipt-number change, before agents post transactions.
import fs from 'node:fs'
import mongoose from 'mongoose'
import dotenv from 'dotenv'
import { Agent } from '../models/Agent.js'
import { ReceiptCounter } from '../models/ReceiptCounter.js'
import { randomAgentCode } from '../utils/receipt.js'

const envPath = fs.existsSync('.env.local') ? '.env.local' : fs.existsSync('backend/.env.local') ? 'backend/.env.local' : '.env'
dotenv.config({ path: envPath })

await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB })

let assigned = 0
const agents = await Agent.find({ receipt_code: { $exists: false } }).select('_id bank_id').lean()
for (const agent of agents) {
  let code = null
  for (let attempt = 0; attempt < 50 && !code; attempt++) {
    const candidate = randomAgentCode()
    const taken = await Agent.exists({ bank_id: agent.bank_id, receipt_code: candidate })
    if (taken) continue
    const res = await Agent.updateOne(
      { _id: agent._id, receipt_code: { $exists: false } },
      { $set: { receipt_code: candidate } },
    )
    if (res.modifiedCount === 1) code = candidate
  }
  if (!code) throw new Error(`Could not allocate a receipt code for agent ${agent._id}`)
  assigned += 1
}

await ReceiptCounter.updateOne({ _id: 'receipt' }, { $setOnInsert: { seq: 0 } }, { upsert: true })

console.log(`Receipt codes assigned: ${assigned}. Receipt counter ready.`)
await mongoose.disconnect()
