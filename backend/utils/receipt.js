import crypto from 'node:crypto'
import { ReceiptCounter } from '../models/ReceiptCounter.js'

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

// Next receipt sequence for one bank. Runs inside the caller's transaction, so a rolled-back entry also rolls back its number.
// Each bank has its own counter, so banks do not queue behind one another.
export async function nextReceiptSequence(session, bankId) {
  const doc = await ReceiptCounter.findOneAndUpdate(
    { _id: `receipt:${bankId}` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', session },
  ).lean()
  return doc.seq
}
