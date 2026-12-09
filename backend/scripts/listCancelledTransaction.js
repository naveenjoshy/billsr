import fs from 'node:fs'
import mongoose from 'mongoose'
import dotenv from 'dotenv'
import { Transaction } from '../models/Transaction.js'
import '../models/Customer.js'
import '../models/Agent.js'
import '../models/Scheme.js'

const envPath = fs.existsSync('.env.local')
    ? '.env.local'
    : fs.existsSync('backend/.env.local')
        ? 'backend/.env.local'
        : '.env'
dotenv.config({ path: envPath })

await mongoose.connect(process.env.MONGODB_URI, {
    dbName: process.env.MONGODB_DB,
})

const cancelled = await Transaction.find({ transaction_status: 'C' })
    .populate('customer_id', 'name account_no')
    .populate('scheme_id', 'scheme_name')
    .sort({ collect_date: -1 })
    .lean()

console.table(
    cancelled.map((t) => ({
        receiptNo: t.receipt_no,
        customer: t.customer_id?.name || '—',
        accountNo: t.customer_id?.account_no || '—',
        scheme: t.scheme_id?.scheme_name || '—',
        type: t.transact_type,
        amount: Number(t.transact_amt),
        date: t.collect_date,
        reason: t.cancellation_info?.cancellation_reason || '',
    })),
)

await mongoose.disconnect()