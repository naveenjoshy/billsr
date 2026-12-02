import dotenv from 'dotenv'
import mongoose from 'mongoose'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(__dirname, '../.env.local') })
dotenv.config({ path: path.resolve(__dirname, '../.env') })

const MODEL_BY_COLLECTION = {
  agents: Agent,
  customers: Customer,
  schemes: Scheme,
  transactions: Transaction,
}

async function run() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB })

  const missing = await AuditLog.find({
    $or: [{ bank_id: null }, { bank_id: { $exists: false } }],
  })
    .select('_id collection_name document_id')
    .lean()

  if (missing.length === 0) {
    console.log('All AuditLog rows already have bank_id.')
    await mongoose.disconnect()
    return
  }

  const byCollection = new Map()
  for (const row of missing) {
    if (!byCollection.has(row.collection_name)) byCollection.set(row.collection_name, [])
    byCollection.get(row.collection_name).push(row)
  }

  const ops = []
  for (const [col, rows] of byCollection.entries()) {
    if (col === 'banks') {
      for (const row of rows) {
        ops.push({
          updateOne: {
            filter: { _id: row._id },
            update: { $set: { bank_id: row.document_id } },
          },
        })
      }
      continue
    }

    const Model = MODEL_BY_COLLECTION[col]
    if (!Model) continue

    const docIds = [...new Set(rows.map((r) => String(r.document_id)))]
    const docs = await Model.find({ _id: { $in: docIds } }).select('_id bank_id').lean()
    const bankMap = new Map(docs.map((d) => [String(d._id), d.bank_id]))

    for (const row of rows) {
      const bankId = bankMap.get(String(row.document_id))
      if (!bankId) continue
      ops.push({
        updateOne: {
          filter: { _id: row._id },
          update: { $set: { bank_id: bankId } },
        },
      })
    }
  }

  if (ops.length > 0) {
    const res = await AuditLog.bulkWrite(ops)
    console.log(`Backfilled bank_id on ${res.modifiedCount} AuditLog rows (scanned ${missing.length}).`)
  } else {
    console.log(`No resolvable bank_id found among ${missing.length} AuditLog rows.`)
  }

  await mongoose.disconnect()
}

run().catch((err) => {
  console.error('Backfill failed:', err.message)
  process.exit(1)
})
