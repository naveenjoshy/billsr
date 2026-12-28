import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { spawnSync } from 'node:child_process'
import mongoose from 'mongoose'
const rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
const uri = rs.getUri()
await mongoose.connect(uri, { dbName: 'mig' })
const c = mongoose.connection.db.collection('transactions')
const A = new mongoose.Types.ObjectId(), B = new mongoose.Types.ObjectId()
// old global index, as the previous code created it
await c.createIndex({ receipt_no: 1 }, { unique: true, name: 'receipt_no_1' })
await c.insertMany([
  { bank_id: A, receipt_no: 'REC-01012026' + '1200' + 'JEN' + '00000003' },
  { bank_id: A, receipt_no: 'REC-01012026' + '1201' + 'JEN' + '00000007' },
  { bank_id: B, receipt_no: 'REC-01012026' + '1202' + 'ABC' + '00000002' },
])
await mongoose.disconnect()
const r = spawnSync('node', ['scripts/backfillBankReceiptCounters.js'], { cwd: process.cwd(), env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: 'mig' }, encoding: 'utf8' })
console.log('script exit', r.status, r.stdout.trim(), r.stderr.trim().slice(0, 300))
await mongoose.connect(uri, { dbName: 'mig' })
const counters = await mongoose.connection.db.collection('receipt_counters').find({}).toArray()
console.log('counters', counters.map((d) => `${d._id} seq=${d.seq}`).join(' | '))
const idx = (await mongoose.connection.db.collection('transactions').indexes()).map((i) => i.name)
console.log('indexes has receipt_no_1:', idx.includes('receipt_no_1'), ' has bank_id_1_receipt_no_1:', idx.includes('bank_id_1_receipt_no_1'))
// second run must be harmless
const r2 = spawnSync('node', ['scripts/backfillBankReceiptCounters.js'], { cwd: process.cwd(), env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: 'mig' }, encoding: 'utf8' })
console.log('rerun exit', r2.status)
await mongoose.disconnect(); await rs.stop()
