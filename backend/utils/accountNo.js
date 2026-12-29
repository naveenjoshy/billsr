import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Customer } from '../models/Customer.js'

const ACCOUNT_NO_PATTERN = /^[A-Za-z0-9-]{1,20}$/
const DUPLICATE_MESSAGE = 'That account number is already assigned to another customer.'

// Answers 409 when the database rejected a save because another customer has the same account number.
// Returns true when it answered, so the caller can stop.
export function sendIfDuplicateAccount(error, res) {
  if (error?.code !== 11000 || !error.keyPattern?.account_no) return false
  res.status(HTTP_STATUS.CONFLICT).json({ message: DUPLICATE_MESSAGE })
  return true
}

// Checks a customer account number before it is saved: correct format, and not used by another customer of the same bank.
// Returns { value } when it can be saved, or { error: { status, message } } when it cannot.
export async function checkAccountNo(raw, { bankId, currentAccountNo, customerId }) {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!ACCOUNT_NO_PATTERN.test(value)) {
    return { error: { status: HTTP_STATUS.BAD_REQUEST, message: 'Account number must be 1–20 letters, digits, or hyphens.' } }
  }
  if (value !== currentAccountNo) {
    const clash = await Customer.findOne({ bank_id: bankId, account_no: value, _id: { $ne: customerId } }).lean()
    if (clash) {
      return { error: { status: HTTP_STATUS.CONFLICT, message: DUPLICATE_MESSAGE } }
    }
  }
  return { value }
}

// The account-number index used to be unique across all banks. Drop it, so the per-bank index is the only rule.
export async function dropLegacyAccountIndex() {
  // Code 26: a new database has no customers collection yet, so there is nothing to drop.
  const indexes = await Customer.collection.indexes().catch((err) => {
    if (err?.code === 26) return []
    throw err
  })
  if (indexes.some((i) => i.name === 'account_no_1')) await Customer.collection.dropIndex('account_no_1')
}
