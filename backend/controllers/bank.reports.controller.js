import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { roundMoney } from '../utils/schemeOpening.js'
import { buildCustomerStatement } from '../utils/statement.js'
import { istDayKey, istMonthBounds, istMonthLabel, istReportRange } from '../utils/istDay.js'
import { findOwnBank, num } from './bank.common.js'

export async function getBankCustomerTransactionReport(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
      .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'name userID' } })
      .lean()

    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found in your bank' })
    }

    const { range = 'today', startDate: qStart, endDate: qEnd, schemeId } = req.query ?? {}

    const { start, end, rangeLabel } = istReportRange(range, qStart, qEnd)

    const schemeFilter = schemeId && mongoose.isValidObjectId(schemeId) ? { scheme_id: schemeId } : {}

    const statement = await buildCustomerStatement({ customerId: customer._id, schemeFilter, start, end })

    res.json({
      bank: {
        name: bank.bank_name || 'Bank of Maharashtra',
      },
      customer: {
        _id: String(customer._id),
        name: customer.name,
        shopName: customer.shop_name || '',
        phone: customer.phone,
        email: customer.email || '',
        address: customer.address || '',
        accountNo: customer.account_no ?? null,
        assignedAgent: customer.agent_id ? {
          name: customer.agent_id.user_id?.name || 'Assigned Agent',
          userID: customer.agent_id.user_id?.userID || 'AGT',
        } : null,
      },
      period: {
        range,
        label: rangeLabel,
        startDate: start.toISOString(),
        endDate: end.toISOString(),
      },
      ...statement,
    })
  } catch (error) {
    console.error('getBankCustomerTransactionReport error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to generate customer statement report.' })
  }
}

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/

const MONTHS_CACHE_MS = 5 * 60 * 1000
const monthsCache = new Map()

// Months that have at least one transaction that is not cancelled, newest first. Cached per bank for a few minutes,
// because the query reads every live transaction of the bank.
export async function listAvailableMonths(bankId) {
  const key = String(bankId)
  const hit = monthsCache.get(key)
  if (hit && Date.now() - hit.at < MONTHS_CACHE_MS) {
    // A list without the current month is stale as soon as that month gets its first entry.
    const currentMonth = istDayKey(new Date()).slice(0, 7)
    if (hit.value[0]?.value === currentMonth || !(await Transaction.exists({
      bank_id: bankId,
      transaction_status: { $ne: 'C' },
      collect_date: { $gte: istMonthBounds(currentMonth).start },
    }))) return hit.value
  }
  const value = await loadAvailableMonths(bankId)
  monthsCache.set(key, { at: Date.now(), value })
  return value
}

async function loadAvailableMonths(bankId) {
  const monthRows = await Transaction.aggregate([
    { $match: { bank_id: bankId, transaction_status: { $ne: 'C' } } },
    {
      $group: {
        _id: {
          $dateToString: { format: '%Y-%m', date: '$collect_date', timezone: '+05:30' },
        },
      },
    },
    { $sort: { _id: -1 } },
  ])

  return monthRows
    .map((r) => r._id)
    .filter((m) => MONTH_PATTERN.test(m))
    .map((m) => {
      const [y, mo] = m.split('-').map(Number)
      return {
        value: m,
        label: new Date(y, mo - 1, 1).toLocaleDateString('en-IN', {
          month: 'short',
          year: 'numeric',
        }),
      }
    })
}

// The month the report covers. Returns null when the requested month is not in YYYY-MM form.
function resolveReportMonth(requested, availableMonths) {
  const currentMonth = istDayKey(new Date()).slice(0, 7)
  const requestedMonth = typeof requested === 'string' && requested.trim()
    ? requested.trim()
    : (availableMonths[0]?.value || currentMonth)

  if (!MONTH_PATTERN.test(requestedMonth)) return null

  const monthParam = availableMonths.length > 0 && !availableMonths.some((m) => m.value === requestedMonth)
    ? availableMonths[0].value
    : requestedMonth
  const { start: startOfMonth, end: endOfMonth } = istMonthBounds(monthParam)

  return {
    monthParam,
    startOfMonth,
    endOfMonth,
    monthLabel: istMonthLabel(startOfMonth),
  }
}

// Narrows the transaction filter to one agent and/or one scheme when the query asks for it.
async function applyReportFilters(bank, query, txFilter) {
  let agentName = 'All Agents'
  const agentParam = typeof query.agentId === 'string' ? query.agentId.trim() : ''
  if (agentParam && agentParam !== 'all' && mongoose.isValidObjectId(agentParam)) {
    txFilter.agent_id = new mongoose.Types.ObjectId(agentParam)
    const matchedAgent = await Agent.findOne({ _id: txFilter.agent_id, bank_id: bank._id })
      .populate('user_id', 'name')
      .lean()
    agentName = matchedAgent?.user_id?.name || 'Selected Agent'
  }

  let schemeName = 'All Schemes'
  const schemeParam = typeof query.schemeId === 'string' ? query.schemeId.trim() : ''
  if (schemeParam && schemeParam !== 'all' && mongoose.isValidObjectId(schemeParam)) {
    txFilter.scheme_id = new mongoose.Types.ObjectId(schemeParam)
    const matchedScheme = await Scheme.findOne({ _id: txFilter.scheme_id, bank_id: bank._id })
      .select('scheme_name')
      .lean()
    schemeName = matchedScheme?.scheme_name || 'Selected Scheme'
  }

  return {
    agentName,
    schemeName,
    agentId: agentParam && agentParam !== 'all' ? agentParam : 'all',
    schemeId: schemeParam && schemeParam !== 'all' ? schemeParam : 'all',
  }
}

// Streams the month's transactions and totals them per customer, per scheme and per day.
async function accumulateReportTotals(txFilter) {
  // Stream rows from the database so a big month never sits in memory all at once.
  const txs = Transaction.find(txFilter)
    .populate('customer_id', 'name shop_name account_no')
    .populate('scheme_id', 'scheme_name')
    .lean()
    .cursor()

  const customerMap = new Map()
  const activeDatesSet = new Set()
  const dailyTotalsMap = new Map()

  for await (const t of txs) {
    const cust = t.customer_id
    const custId = cust?._id ? String(cust._id) : 'unknown'
    const schemeId = t.scheme_id?._id ? String(t.scheme_id._id) : 'default'
    const sName = t.scheme_id?.scheme_name || 'General'
    const amt = num(t.transact_amt)
    const isDeposit = t.transact_type === 'D'
    const isCash = (t.transact_mode || 'C') === 'C'
    const delta = isDeposit ? amt : -amt
    const dateKey = istDayKey(t.collect_date)

    activeDatesSet.add(dateKey)
    const prevDayTotal = dailyTotalsMap.get(dateKey) || { cash: 0, transfer: 0, total: 0 }
    dailyTotalsMap.set(dateKey, {
      cash: roundMoney(prevDayTotal.cash + (isCash ? delta : 0)),
      transfer: roundMoney(prevDayTotal.transfer + (!isCash ? delta : 0)),
      total: roundMoney(prevDayTotal.total + delta),
    })

    if (!customerMap.has(custId)) {
      customerMap.set(custId, {
        customerId: custId,
        customerName: cust?.name || cust?.shop_name || '—',
        accountNo: cust?.account_no || '—',
        schemesMap: new Map(),
        dailyMap: new Map(),
        totalCollected: 0,
      })
    }

    const entry = customerMap.get(custId)
    if (!entry.schemesMap.has(schemeId)) {
      entry.schemesMap.set(schemeId, {
        schemeId,
        schemeName: sName,
        collected: 0,
      })
    }
    const schemeEntry = entry.schemesMap.get(schemeId)
    schemeEntry.collected = roundMoney(schemeEntry.collected + delta)
    entry.totalCollected = roundMoney(entry.totalCollected + delta)

    if (!entry.dailyMap.has(dateKey)) {
      entry.dailyMap.set(dateKey, {
        schemesMap: new Map(),
        total: 0,
      })
    }
    const dayEntry = entry.dailyMap.get(dateKey)
    if (!dayEntry.schemesMap.has(schemeId)) {
      dayEntry.schemesMap.set(schemeId, {
        schemeId,
        schemeName: sName,
        collected: 0,
      })
    }
    const daySchemeEntry = dayEntry.schemesMap.get(schemeId)
    daySchemeEntry.collected = roundMoney(daySchemeEntry.collected + delta)
    dayEntry.total = roundMoney(dayEntry.total + delta)
  }

  return { customerMap, activeDatesSet, dailyTotalsMap }
}

// One report row per customer, ordered by account number, each with its daily breakdown.
function buildReportRows(customerMap) {
  return Array.from(customerMap.values())
    .sort((a, b) =>
      String(a.accountNo || '').localeCompare(String(b.accountNo || ''), undefined, { numeric: true }) ||
      String(a.customerName || '').localeCompare(String(b.customerName || '')),
    )
    .map((entry, idx) => {
      const daily = {}
      for (const [dateKey, dayEntry] of entry.dailyMap.entries()) {
        daily[dateKey] = {
          schemes: Array.from(dayEntry.schemesMap.values()).sort((a, b) =>
            a.schemeName.localeCompare(b.schemeName),
          ),
          total: dayEntry.total,
        }
      }
      return {
        serialNumber: idx + 1,
        customerId: entry.customerId,
        customerName: entry.customerName,
        accountNo: entry.accountNo,
        schemes: Array.from(entry.schemesMap.values()).sort((a, b) =>
          a.schemeName.localeCompare(b.schemeName),
        ),
        daily,
        totalCollected: entry.totalCollected,
      }
    })
}

export async function getMonthlyConsolidatedReport(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const availableMonths = await listAvailableMonths(bank._id)
    const month = resolveReportMonth(req.query.month, availableMonths)
    if (!month) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Invalid month format. Expected YYYY-MM.',
      })
    }

    const txFilter = {
      bank_id: bank._id,
      transaction_status: { $ne: 'C' },
      collect_date: { $gte: month.startOfMonth, $lte: month.endOfMonth },
    }
    const filters = await applyReportFilters(bank, req.query, txFilter)
    const { customerMap, activeDatesSet, dailyTotalsMap } = await accumulateReportTotals(txFilter)

    const detailedDays = Array.from(activeDatesSet)
      .sort()
      .map((dateKey) => {
        const [, m, d] = dateKey.split('-')
        return {
          dateKey,
          dayLabel: `${d}/${m}`,
        }
      })

    const rows = buildReportRows(customerMap)
    const grandTotal = roundMoney(rows.reduce((sum, r) => sum + r.totalCollected, 0))
    const grandCashTotal = roundMoney(
      Array.from(dailyTotalsMap.values()).reduce((sum, d) => sum + d.cash, 0),
    )
    const grandTransferTotal = roundMoney(
      Array.from(dailyTotalsMap.values()).reduce((sum, d) => sum + d.transfer, 0),
    )

    res.json({
      bankName: bank.bank_name,
      month: month.monthParam,
      monthLabel: month.monthLabel,
      availableMonths,
      agentId: filters.agentId,
      agentName: filters.agentName,
      schemeId: filters.schemeId,
      schemeName: filters.schemeName,
      detailedDays,
      dailyTotals: Object.fromEntries(dailyTotalsMap.entries()),
      rows,
      grandCashTotal,
      grandTransferTotal,
      grandTotal,
    })
  } catch (error) {
    console.error('getMonthlyConsolidatedReport error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      message: 'Unable to generate monthly consolidated report.',
    })
  }
}

