import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Bank } from '../models/Bank.js'

export const DAY_MS = 24 * 60 * 60 * 1000

export const RISK_THRESHOLD = 0.8

export const APPROACH_THRESHOLD = 0.85

export const num = (value) => (value == null ? 0 : Number(value.toString()))

export const money = (val) => '₹' + Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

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
