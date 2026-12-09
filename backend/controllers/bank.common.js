import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Bank } from '../models/Bank.js'
import { Transaction } from '../models/Transaction.js'

export const DAY_MS = 24 * 60 * 60 * 1000

export const RISK_THRESHOLD = 0.8

export const APPROACH_THRESHOLD = 0.85

export const num = (value) => (value == null ? 0 : Number(value.toString()))

export const money = (val) => '₹' + Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Per agent: cash held in the agent's holding window (deposits minus withdrawals) and the oldest row in that window.
export async function netCashByAgent(bankId, agents, now = Date.now()) {
  const holdingMs = (agent) => Math.max(agent.cash_holding_days || 1, 1) * DAY_MS
  const result = new Map()
  if (agents.length === 0) return result

  const sinceByAgent = new Map()
  let maxMs = 0
  for (const agent of agents) {
    const key = String(agent._id)
    sinceByAgent.set(key, now - holdingMs(agent))
    result.set(key, { rawHeld: 0, oldestMs: Infinity })
    maxMs = Math.max(maxMs, holdingMs(agent))
  }

  const rows = await Transaction.find({
    bank_id: bankId,
    transact_mode: 'C',
    transaction_status: { $ne: 'C' },
    handover_status: { $ne: 'handed_over' },
    collect_date: { $gte: new Date(now - maxMs) },
  })
    .select('agent_id transact_type transact_amt collect_date')
    .lean()

  for (const row of rows) {
    const key = String(row.agent_id)
    const since = sinceByAgent.get(key)
    const txMs = new Date(row.collect_date).getTime()
    if (since === undefined || txMs < since) continue
    const entry = result.get(key)
    const amt = num(row.transact_amt)
    entry.rawHeld += row.transact_type === 'D' ? amt : -amt
    entry.oldestMs = Math.min(entry.oldestMs, txMs)
  }
  return result
}

export function parseDateBounds(dateStr) {
  let targetDate
  if (typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    const [year, month, day] = dateStr.trim().split('-').map(Number)
    targetDate = new Date(year, month - 1, day)
  } else if (dateStr && dateStr !== 'today') {
    targetDate = new Date(dateStr)
  } else {
    targetDate = new Date()
  }

  if (Number.isNaN(targetDate.getTime())) {
    targetDate = new Date()
  }

  const startOfDay = new Date(targetDate)
  startOfDay.setHours(0, 0, 0, 0)
  const endOfDay = new Date(targetDate)
  endOfDay.setHours(23, 59, 59, 999)

  return { startOfDay, endOfDay, targetDate }
}

export async function findOwnBank(req, res) {
  const bank = await Bank.findOne({ user_id: req.auth.sub }).lean()
  if (!bank) res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.NO_BANK_LINKED })
  return bank
}

export function buildBankAuditFilter(bankId, dateQuery = null) {
  const filter = {
    bank_id: bankId,
    collection_name: { $in: ['agents', 'customers', 'schemes', 'transactions'] },
  }
  if (dateQuery && Object.keys(dateQuery).length > 0) {
    filter.updated_date = dateQuery
  }
  return filter
}

export function licenseState(bank) {
  const daysLeft = Math.ceil((new Date(bank.license_expiry).getTime() - Date.now()) / DAY_MS)
  const accountStatus = bank.compliance_status?.account_status
  let status = daysLeft <= 15 ? 'expiring' : 'active'
  if (accountStatus === 'Suspended') status = 'suspended'
  else if (accountStatus === 'Grace') status = 'grace'
  return { daysLeft, status }
}
