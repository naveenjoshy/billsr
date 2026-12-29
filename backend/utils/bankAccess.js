import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { istDayEnd, istDayKey, istDayStart } from './istDay.js'

// Licence and grace dates are whole days: they hold until that day ends in India.
const isOver = (date, now) => istDayEnd(istDayKey(date)).getTime() < now

// Blocked when the bank is suspended, or its licence has run out and no grace period covers it.
export function isBankBlocked(bank, now = Date.now()) {
  const { account_status: status, grace_period_end: graceEnd } = bank.compliance_status ?? {}
  if (status === 'Suspended') return true
  if (!isOver(bank.license_expiry, now)) return false
  return !(status === 'Grace' && (!graceEnd || !isOver(graceEnd, now)))
}

// Older collections are accepted for this long after a block lifts.
export const BLOCK_UPLOAD_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

// When the current block began, or null when the bank is not blocked.
export function blockedSince(bank, now = Date.now()) {
  if (!isBankBlocked(bank, now)) return null
  const { account_status: status, grace_period_end: graceEnd, suspended_at: suspendedAt } = bank.compliance_status ?? {}
  const starts = []
  // Banks suspended before suspended_at existed fall back to their last change.
  if (status === 'Suspended') starts.push(new Date(suspendedAt ?? bank.audit_trail?.modified_at ?? now).getTime())
  const lastValid = status === 'Grace' && graceEnd ? Math.max(new Date(graceEnd), new Date(bank.license_expiry)) : bank.license_expiry
  if (isOver(lastValid, now)) starts.push(istDayEnd(istDayKey(lastValid)).getTime())
  return new Date(Math.min(...starts))
}

// Call after changing a bank that may have been blocked: records the block that just lifted.
export function recordLiftedBlock(bank, since, now = Date.now()) {
  if (!since || isBankBlocked(bank, now)) return
  const { block_from: from, block_until: until } = bank.compliance_status
  // A second block soon after the first keeps the earlier start, so its queued entries are not cut off.
  const stillOpen = until && now - new Date(until).getTime() < BLOCK_UPLOAD_WINDOW_MS
  bank.compliance_status.block_from = stillOpen && from < since ? from : since
  bank.compliance_status.block_until = new Date(now)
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

const LICENSE_WARNING_DAYS = 15

// What an agent is told at sign-in when the bank's licence ends soon or has ended (grace period), or null.
export async function licenseNotice(userId, now = Date.now()) {
  const agent = await Agent.findOne({ user_id: userId }).select('bank_id').lean()
  const bank = agent && await Bank.findById(agent.bank_id).select('license_expiry').lean()
  if (!bank) return null
  const expiry = istDayKey(bank.license_expiry)
  const days = Math.round((istDayStart(expiry) - istDayStart(istDayKey(now))) / (24 * 60 * 60 * 1000))
  if (days > LICENSE_WARNING_DAYS) return null
  const date = expiry.split('-').reverse().join('/')
  if (days < 0) return `Your bank's app licence expired on ${date}. Please tell your bank to renew it.`
  const when = days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`
  return `Your bank's app licence expires ${when}, on ${date}. Please tell your bank to renew it.`
}

// The same rule for many logins at once: which of these users belong to a blocked bank.
export async function blockedUserIds(logins) {
  const idsFor = (role) => logins.filter((login) => login.role === role).map((login) => String(login.sub))
  const bankUsers = idsFor('Bank')
  const agentUsers = idsFor('Agent')
  if (!bankUsers.length && !agentUsers.length) return new Set()
  const agents = agentUsers.length
    ? await Agent.find({ user_id: { $in: agentUsers } }).select('user_id bank_id').lean()
    : []
  const banks = await Bank.find({ $or: [{ user_id: { $in: bankUsers } }, { _id: { $in: agents.map((a) => a.bank_id) } }] })
    .select('user_id license_expiry compliance_status')
    .lean()
  const blocked = banks.filter((bank) => isBankBlocked(bank))
  const blockedBanks = new Set(blocked.map((bank) => String(bank._id)))
  return new Set([
    ...blocked.map((bank) => String(bank.user_id)),
    ...agents.filter((a) => blockedBanks.has(String(a.bank_id))).map((a) => String(a.user_id)),
  ])
}
