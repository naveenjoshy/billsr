import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Bank } from '../models/Bank.js'
import { Transaction } from '../models/Transaction.js'
import { istDayEnd, istDayKey, istDayStart, istTimeLabel } from '../utils/istDay.js'
import { auditType } from '../utils/auditType.js'

export const DAY_MS = 24 * 60 * 60 * 1000

export const RISK_THRESHOLD = 0.8

export const APPROACH_THRESHOLD = 0.85

export const num = (value) => (value == null ? 0 : Number(value.toString()))

export const sumBy = (rows, type) =>
  rows.filter((row) => row.transact_type === type).reduce((sum, row) => sum + num(row.transact_amt), 0)

export const money = (val) => '₹' + Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Per agent: cash not yet handed over (deposits minus withdrawals), however old, and the oldest such row.
export async function netCashByAgent(bankId, agents) {
  const result = new Map()
  if (agents.length === 0) return result
  for (const agent of agents) result.set(String(agent._id), { rawHeld: 0, oldestMs: Infinity })

  const groups = await Transaction.aggregate([
    {
      $match: {
        bank_id: bankId,
        transact_mode: 'C',
        transaction_status: { $ne: 'C' },
        handover_status: { $ne: 'handed_over' },
        agent_id: { $in: agents.map((agent) => agent._id) },
      },
    },
    {
      $group: {
        _id: '$agent_id',
        rawHeld: {
          $sum: {
            $cond: [
              { $eq: ['$transact_type', 'D'] },
              { $toDouble: '$transact_amt' },
              { $multiply: [{ $toDouble: '$transact_amt' }, -1] },
            ],
          },
        },
        oldest: { $min: '$collect_date' },
      },
    },
  ])

  for (const group of groups) {
    const entry = result.get(String(group._id))
    if (!entry) continue
    entry.rawHeld = group.rawHeld
    entry.oldestMs = new Date(group.oldest).getTime()
  }
  return result
}

// The India day a request asks for: 'YYYY-MM-DD', or any date/time, or today when missing or invalid.
export function parseDateBounds(dateStr) {
  const text = typeof dateStr === 'string' ? dateStr.trim() : ''
  let day = /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(istDayStart(text).getTime()) ? text : null
  if (!day) {
    const instant = text && text !== 'today' ? new Date(text) : new Date()
    day = istDayKey(Number.isNaN(instant.getTime()) ? new Date() : instant)
  }
  return { startOfDay: istDayStart(day), endOfDay: istDayEnd(day) }
}

export async function findOwnBank(req, res) {
  const bank = await Bank.findOne({ user_id: req.auth.sub }).lean()
  if (!bank) res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.NO_BANK_LINKED })
  return bank
}

export function buildBankAuditFilter(bankId, dateQuery = null) {
  const filter = {
    bank_id: bankId,
    collection_name: { $in: ['agents', 'customers', 'schemes', 'transactions', 'handovers'] },
  }
  if (dateQuery && Object.keys(dateQuery).length > 0) {
    filter.updated_date = dateQuery
  }
  return filter
}

// One row of the bank's audit list. Only real audit log entries are shown.
export function toAuditEvent(log) {
  const at = log.updated_date || new Date()
  const source = { transactions: 'System Core', customers: 'Route Manager', handovers: 'Teller Central' }
  return {
    id: String(log._id),
    description: log.description || `Event logged in ${log.collection_name}`,
    timestamp: new Date(at).toISOString(),
    date: istDayKey(at),
    time: log.updated_date ? istTimeLabel(log.updated_date) : '—',
    source: source[log.collection_name] ?? 'Audit Watchdog',
    type: auditType(log.description),
    user: log.updated_by?.name || null,
  }
}

export function licenseState(bank) {
  const daysLeft = Math.ceil((new Date(bank.license_expiry).getTime() - Date.now()) / DAY_MS)
  const accountStatus = bank.compliance_status?.account_status
  let status = daysLeft <= 15 ? 'expiring' : 'active'
  if (accountStatus === 'Suspended') status = 'suspended'
  else if (accountStatus === 'Grace') status = 'grace'
  return { daysLeft, status }
}

// Monthly target used when a customer's scheme has no individual target set.
export const DEFAULT_MONTHLY_TARGET = 15000

// Bank approval status of a customer. Old records may have no status, so fall back to is_approved.
export const effectiveStatus = (customer) => customer.status || (customer.is_approved !== false ? 'A' : 'P')

// A customer can sign in to the statement page: email proven by code, and approved by the bank (active or deactivated).
export const canUsePortal = (customer) =>
  Boolean(customer.email && customer.email_verified && ['A', 'I'].includes(effectiveStatus(customer)))
