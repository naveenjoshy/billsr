// One-time for existing data: gives audit rows written before expires_at existed their expiry date, then drops the
// old 7-year index on updated_date. Safe to run again. Run it once after deploying the audit retention change.
import fs from 'node:fs'
import mongoose from 'mongoose'
import dotenv from 'dotenv'
import { AuditLog, AUDIT_KEEP_OTHER_MS, AUDIT_KEEP_TRANSACTION_MS } from '../models/AuditLog.js'

const envPath = fs.existsSync('.env.local') ? '.env.local' : fs.existsSync('backend/.env.local') ? 'backend/.env.local' : '.env'
dotenv.config({ path: envPath })

await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB })
await AuditLog.init() // builds the expires_at index before the old one goes

const withExpiry = (field, keepMs) => AuditLog.updateMany(
  { expires_at: { $exists: false }, ...field },
  [{ $set: { expires_at: { $add: ['$updated_date', keepMs] } } }],
)
const transactions = await withExpiry({ collection_name: 'transactions' }, AUDIT_KEEP_TRANSACTION_MS)
const others = await withExpiry({ collection_name: { $ne: 'transactions' } }, AUDIT_KEEP_OTHER_MS)

const indexes = await AuditLog.collection.indexes()
if (indexes.some((i) => i.name === 'updated_date_1')) await AuditLog.collection.dropIndex('updated_date_1')

console.log(`Expiry set: ${transactions.modifiedCount} collection rows (1 year), ${others.modifiedCount} other rows (7 years). Old index removed.`)
await mongoose.disconnect()
