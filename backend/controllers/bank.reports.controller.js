import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { roundMoney, computeReportOpening } from '../utils/schemeOpening.js'
import { pad2 } from '../utils/date.js'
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

    let start = new Date()
    let end = new Date()
    let rangeLabel = 'Today'

    const formatD = (d) => `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`

    if (range === 'today') {
      start.setHours(0, 0, 0, 0)
      end.setHours(23, 59, 59, 999)
      rangeLabel = `Today (${formatD(start)})`
    } else if (range === 'week') {
      const day = start.getDay()
      const diff = start.getDate() - (day === 0 ? 6 : day - 1)
      start = new Date(start.setDate(diff))
      start.setHours(0, 0, 0, 0)
      end = new Date()
      end.setHours(23, 59, 59, 999)
      rangeLabel = `This Week (${formatD(start)} - ${formatD(end)})`
    } else if (range === 'month') {
      start = new Date(start.getFullYear(), start.getMonth(), 1, 0, 0, 0, 0)
      end = new Date(start.getFullYear(), start.getMonth() + 1, 0, 23, 59, 59, 999)
      rangeLabel = `This Month (${start.toLocaleString('en-IN', { month: 'long', year: 'numeric' })})`
    } else if (range === 'year') {
      start = new Date(start.getFullYear(), 0, 1, 0, 0, 0, 0)
      end = new Date(start.getFullYear(), 11, 31, 23, 59, 59, 999)
      rangeLabel = `This Year (${start.getFullYear()})`
    } else if (range === 'custom') {
      if (qStart) start = new Date(qStart)
      if (qEnd) end = new Date(qEnd)
      if (isNaN(start.getTime())) start = new Date()
      if (isNaN(end.getTime())) end = new Date()
      start.setHours(0, 0, 0, 0)
      end.setHours(23, 59, 59, 999)
      rangeLabel = `Custom (${formatD(start)} to ${formatD(end)})`
    }

    const schemeFilter = schemeId && mongoose.isValidObjectId(schemeId) ? { scheme_id: schemeId } : {}

    // Opening balance at the start of the selected period
    const openingBalance = await computeReportOpening({ customerId: customer._id, schemeFilter, start, end })

    // Fetch transactions in range
    const txList = await Transaction.find({
      customer_id: customer._id,
      collect_date: { $gte: start, $lte: end },
      ...schemeFilter,
    })
      .sort({ collect_date: 1, _id: 1 })
      .populate('scheme_id', 'scheme_name')
      .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'name userID' } })
      .lean()

    let runningBal = openingBalance
    let cashReceipts = 0
    let transferReceipts = 0
    let cashPayments = 0
    let transferPayments = 0
    let cashReceiptCount = 0
    let transferReceiptCount = 0
    let cashPaymentCount = 0
    let transferPaymentCount = 0
    let cancelledCount = 0

    const formattedTransactions = txList.map((t) => {
      const isCancelled = t.transaction_status === 'C'
      const isPending = t.transaction_status === 'P'
      const amt = Number(t.transact_amt) || 0
      const isDeposit = (t.transact_type || 'D') === 'D'
      const isCash = (t.transact_mode || 'C') === 'C'

      if (isCancelled) {
        cancelledCount++
      } else {
        if (isDeposit) {
          runningBal += amt
          if (isCash) {
            cashReceipts += amt
            cashReceiptCount++
          } else {
            transferReceipts += amt
            transferReceiptCount++
          }
        } else {
          runningBal = Math.max(runningBal - amt, 0)
          if (isCash) {
            cashPayments += amt
            cashPaymentCount++
          } else {
            transferPayments += amt
            transferPaymentCount++
          }
        }
      }

      const txDate = t.collect_date
      const d = txDate ? new Date(txDate) : new Date()

      return {
        _id: String(t._id),
        receiptNo: t.receipt_no,
        date: formatD(d),
        time: d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }),
        rawDate: d.toISOString(),
        scheme: t.scheme_id?.scheme_name || 'Scheme',
        type: isDeposit ? 'CR' : 'DR',
        transactType: t.transact_type,
        mode: isCash ? 'Cash' : 'Transfer',
        transactMode: t.transact_mode || 'C',
        amount: amt,
        runningBalance: runningBal,
        status: isCancelled ? 'Cancelled' : isPending ? 'Pending Cancellation' : 'Completed',
        statusCode: t.transaction_status,
        collectedBy: t.agent_id?.user_id?.name || 'Agent',
      }
    })

    const totalReceipts = cashReceipts + transferReceipts
    const totalPayments = cashPayments + transferPayments
    const netDifference = totalReceipts - totalPayments
    const closingBalance = openingBalance + netDifference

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
      openingBalance,
      summary: {
        receipts: {
          cash: cashReceipts,
          transfer: transferReceipts,
          total: totalReceipts,
          count: cashReceiptCount + transferReceiptCount,
          cashCount: cashReceiptCount,
          transferCount: transferReceiptCount,
        },
        payments: {
          cash: cashPayments,
          transfer: transferPayments,
          total: totalPayments,
          count: cashPaymentCount + transferPaymentCount,
          cashCount: cashPaymentCount,
          transferCount: transferPaymentCount,
        },
        netDifference,
        closingBalance,
        totalTransactions: txList.length,
        cancelledCount,
      },
      transactions: formattedTransactions,
    })
  } catch (error) {
    console.error('getBankCustomerTransactionReport error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to generate customer statement report.' })
  }
}

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/

const MONTHS_CACHE_MS = 5 * 60 * 1000
const monthsCache = new Map()

// Months that have at least one completed transaction, newest first. Cached per bank for a few minutes,
// because the query reads every completed transaction of the bank.
export async function listAvailableMonths(bankId) {
  const key = String(bankId)
  const hit = monthsCache.get(key)
  if (hit && Date.now() - hit.at < MONTHS_CACHE_MS) return hit.value
  const value = await loadAvailableMonths(bankId)
  monthsCache.set(key, { at: Date.now(), value })
  return value
}

async function loadAvailableMonths(bankId) {
  const monthRows = await Transaction.aggregate([
    { $match: { bank_id: bankId, transaction_status: 'A' } },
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
  const now = new Date()
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const requestedMonth = typeof requested === 'string' && requested.trim()
    ? requested.trim()
    : (availableMonths[0]?.value || currentMonth)

  if (!MONTH_PATTERN.test(requestedMonth)) return null

  const monthParam = availableMonths.length > 0 && !availableMonths.some((m) => m.value === requestedMonth)
    ? availableMonths[0].value
    : requestedMonth
  const [, yearStr, monthStr] = MONTH_PATTERN.exec(monthParam)
  const year = Number(yearStr)
  const monthIndex = Number(monthStr) - 1
  const startOfMonth = new Date(year, monthIndex, 1, 0, 0, 0, 0)
  const endOfMonth = new Date(year, monthIndex + 1, 0, 23, 59, 59, 999)

  return {
    monthParam,
    startOfMonth,
    endOfMonth,
    monthLabel: startOfMonth.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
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

// Calendar day in India time, as YYYY-MM-DD.
function toIstDateKey(d) {
  const ist = new Date(new Date(d).getTime() + 330 * 60 * 1000)
  const y = ist.getUTCFullYear()
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0')
  const day = String(ist.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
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
    const dateKey = toIstDateKey(t.collect_date)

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
      transaction_status: 'A',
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

