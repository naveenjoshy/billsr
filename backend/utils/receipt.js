import crypto from 'node:crypto'
import { ReceiptCounter } from '../models/ReceiptCounter.js'
import { Transaction } from '../models/Transaction.js'

// Receipt number: REC-<ddmmyyyy><hhmm><agent code><8-digit sequence>, with the time in India time (IST).
export function buildReceiptNo({ txTime, agentCode, seq }) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(txTime))
      .map((p) => [p.type, p.value]),
  )
  return `REC-${parts.day}${parts.month}${parts.year}${parts.hour}${parts.minute}${agentCode}${String(seq).padStart(8, '0')}`
}

// Random three capital letters. The database enforces uniqueness per bank; callers retry on a clash.
export const randomAgentCode = () =>
  Array.from({ length: 3 }, () => String.fromCharCode(65 + crypto.randomInt(26))).join('')

export const isAgentCodeClash = (err) => err?.code === 11000 && Boolean(err.keyPattern?.receipt_code)

// Highest sequence a bank has already issued. Receipts before the per-bank counter came from one global counter.
async function highestIssuedSequence(bankId, session) {
  const [row] = await Transaction.aggregate([
    { $match: { bank_id: bankId, receipt_no: { $regex: '\\d{8}$' } } },
    { $project: { seq: { $toInt: { $substrCP: ['$receipt_no', { $subtract: [{ $strLenCP: '$receipt_no' }, 8] }, 8] } } } },
    { $group: { _id: null, max: { $max: '$seq' } } },
  ]).session(session)
  return row?.max ?? 0
}

// shortcut: one counter row per bank serialises receipts, fine for tens of agents per bank; upgrade if posting latency grows
// Next receipt sequence for one bank. Runs inside the caller's transaction, so a rolled-back entry also rolls back its number.
// Each bank has its own counter, so banks do not queue behind one another.
export async function nextReceiptSequence(session, bankId) {
  const _id = `receipt:${bankId}`
  // A bank's first receipt starts its counter after the numbers it already issued, so a new counter cannot repeat one.
  if (!(await ReceiptCounter.exists({ _id }).session(session))) {
    await ReceiptCounter.updateOne({ _id }, { $max: { seq: await highestIssuedSequence(bankId, session) } }, { upsert: true, session })
  }
  const doc = await ReceiptCounter.findOneAndUpdate(
    { _id },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', session },
  ).lean()
  return doc.seq
}

// The receipt-number index used to be unique across all banks. Drop it, so the per-bank index is the only rule.
export async function dropLegacyReceiptIndex() {
  const indexes = await Transaction.collection.indexes()
  if (indexes.some((i) => i.name === 'receipt_no_1')) await Transaction.collection.dropIndex('receipt_no_1')
}
