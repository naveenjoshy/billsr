import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'

// Blocked when the bank is suspended, or its licence has run out and no grace period covers it.
export function isBankBlocked(bank, now = Date.now()) {
  const { account_status: status, grace_period_end: graceEnd } = bank.compliance_status ?? {}
  if (status === 'Suspended') return true
  if (!(new Date(bank.license_expiry).getTime() <= now)) return false
  return !(status === 'Grace' && (!graceEnd || new Date(graceEnd).getTime() > now))
}

// The error to send when this bank or agent login belongs to a blocked bank, or null.
export async function bankAccessError(userId, role) {
  let filter
  if (role === 'Bank') {
    filter = { user_id: userId }
  } else if (role === 'Agent') {
    const agent = await Agent.findOne({ user_id: userId }).select('bank_id').lean()
    if (agent) filter = { _id: agent.bank_id }
  }
  if (!filter) return null
  const bank = await Bank.findOne(filter).select('license_expiry compliance_status').lean()
  if (!bank || !isBankBlocked(bank)) return null
  return {
    errorStatus: HTTP_STATUS.FORBIDDEN,
    errorMessage: "Your bank's access is suspended or its licence has expired. Please contact the administrator.",
    errorCode: 'BANK_ACCESS_BLOCKED',
  }
}
