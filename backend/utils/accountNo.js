import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Customer } from '../models/Customer.js'

const ACCOUNT_NO_PATTERN = /^[A-Za-z0-9-]{1,20}$/

// Checks a customer account number before it is saved: correct format, and not used by another customer.
// Returns { value } when it can be saved, or { error: { status, message } } when it cannot.
export async function checkAccountNo(raw, { currentAccountNo, customerId }) {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!ACCOUNT_NO_PATTERN.test(value)) {
    return { error: { status: HTTP_STATUS.BAD_REQUEST, message: 'Account number must be 1–20 letters, digits, or hyphens.' } }
  }
  if (value !== currentAccountNo) {
    const clash = await Customer.findOne({ account_no: value, _id: { $ne: customerId } }).lean()
    if (clash) {
      return { error: { status: HTTP_STATUS.CONFLICT, message: 'That account number is already assigned to another customer.' } }
    }
  }
  return { value }
}
