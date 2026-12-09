import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { User } from '../models/User.js'
import { Customer } from '../models/Customer.js'
import { Transaction } from '../models/Transaction.js'
import { computeReportOpening } from '../utils/schemeOpening.js'
import { toLatLng } from '../utils/geo.js'
import { pad2 } from '../utils/date.js'
import { DAY_MS, sumBy } from './bank.common.js'

export async function getAgentLedger(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })
    }

    const [user, bank] = await Promise.all([
      User.findById(req.auth.sub).select('userID name').lean(),
      Bank.findById(agent.bank_id).select('bank_name').lean(),
    ])

    // Parse date query parameter (e.g. YYYY-MM-DD or default to today)
    let targetDate
    const dateQuery = typeof req.query.date === 'string' ? req.query.date.trim() : ''
    if (dateQuery && /^\d{4}-\d{2}-\d{2}$/.test(dateQuery)) {
      const [y, m, d] = dateQuery.split('-').map(Number)
      targetDate = new Date(y, m - 1, d)
    } else if (dateQuery && dateQuery !== 'today') {
      targetDate = new Date(dateQuery)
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

    const dateFormatted = `${targetDate.getFullYear()}-${pad2(targetDate.getMonth() + 1)}-${pad2(targetDate.getDate())}`

    const transactions = await Transaction.find({
      agent_id: agent._id,
      collect_date: { $gte: startOfDay, $lte: endOfDay },
    })
      .sort({ collect_date: -1, _id: -1 })
      .populate('customer_id', 'name shop_name account_no address phone location')
      .populate('scheme_id', 'scheme_name')
      .lean()

    let cashReceipts = 0
    let transferReceipts = 0
    let cashPayments = 0
    let transferPayments = 0
    let cashReceiptCount = 0
    let transferReceiptCount = 0
    let cashPaymentCount = 0
    let transferPaymentCount = 0
    let cancelledCount = 0
    let pendingCancelCount = 0

    const formattedTxList = transactions.map((t) => {
      const isCancelled = t.transaction_status === 'C'
      const isPendingCancel = t.transaction_status === 'P'
      const amt = Number(t.transact_amt) || 0
      const isDeposit = (t.transact_type || 'D') === 'D'
      const isCash = (t.transact_mode || 'C') === 'C'

      if (isCancelled) {
        cancelledCount++
      } else {
        if (isPendingCancel) {
          pendingCancelCount++
        }
        if (isDeposit) {
          if (isCash) {
            cashReceipts += amt
            cashReceiptCount++
          } else {
            transferReceipts += amt
            transferReceiptCount++
          }
        } else {
          if (isCash) {
            cashPayments += amt
            cashPaymentCount++
          } else {
            transferPayments += amt
            transferPaymentCount++
          }
        }
      }

      return {
        _id: String(t._id),
        receiptNo: t.receipt_no,
        customerId: t.customer_id?._id ? String(t.customer_id._id) : null,
        customer: t.customer_id?.name || t.customer_id?.shop_name || null,
        shopName: t.customer_id?.shop_name || '',
        accountNo: t.customer_id?.account_no ?? null,
        phone: t.customer_id?.phone || '',
        address: t.customer_id?.address || '',
        location: toLatLng(t.customer_id?.location),
        scheme: t.scheme_id?.scheme_name ?? null,
        type: t.transact_type,
        mode: t.transact_mode || 'C',
        amount: amt,
        statusCode: t.transaction_status,
        status:
          t.transaction_status === 'A'
            ? 'Completed'
            : t.transaction_status === 'P'
              ? 'Pending Cancellation'
              : t.transaction_status === 'C'
                ? 'Cancelled'
                : 'Pending',
        cancellationReason: t.cancellation_info?.cancellation_reason || null,
        openingBalance:
          t.balance_snapshot?.old_balance != null
            ? Number(t.balance_snapshot.old_balance)
            : (t.balance_snapshot?.opening_bal != null ? Number(t.balance_snapshot.opening_bal) : undefined),
        newBalance:
          t.balance_snapshot?.new_balance != null
            ? Number(t.balance_snapshot.new_balance)
            : undefined,
        balance_snapshot: t.balance_snapshot || null,
        at: t.collect_date,
        transactTime: t.collect_date,
        transactionTime: t.collect_date,
        isCompleted: t.transaction_status === 'A',
      }
    })

    const totalReceipts = cashReceipts + transferReceipts
    const totalPayments = cashPayments + transferPayments
    const cashBalanceAtHand = cashReceipts - cashPayments

    // Also get current cash holding status
    const now = Date.now()
    const holdingDays = Math.max(agent.cash_holding_days ?? 1, 1)
    const since = new Date(now - holdingDays * DAY_MS)
    const windowRows = await Transaction.find({
      agent_id: agent._id,
      transact_mode: 'C',
      transaction_status: { $ne: 'C' },
      collect_date: { $gte: since },
    })
      .select('transact_type transact_amt')
      .lean()
    const currentHeldCash = Math.max(
      sumBy(windowRows, 'D') - sumBy(windowRows, 'W'),
      0,
    )

    res.json({
      date: dateFormatted,
      bank: {
        name: bank?.bank_name || null,
      },
      agent: {
        name: user?.name || null,
        userID: user?.userID || null,
      },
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
        cashBalanceAtHand,
        currentHeldCash,
        totalTransactions: transactions.length,
        activeCount: cashReceiptCount + transferReceiptCount + cashPaymentCount + transferPaymentCount,
        cancelledCount,
        pendingCancelCount,
      },
      transactions: formattedTxList,
    })
  } catch (error) {
    console.error('getAgentLedger error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to fetch agent ledger records.' })
  }
}

export async function getCustomerTransactionReport(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid customer ID.' })
    }

    const [customer, user, bank] = await Promise.all([
      Customer.findOne({ _id: id, agent_id: agent._id }).lean(),
      User.findById(req.auth.sub).select('userID name').lean(),
      Bank.findById(agent.bank_id).select('bank_name').lean(),
    ])

    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found or not assigned to you.' })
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

    // Scheme filter if specified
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
        scheme: t.scheme_id?.scheme_name || null,
        type: isDeposit ? 'CR' : 'DR',
        transactType: t.transact_type,
        mode: isCash ? 'Cash' : 'Transfer',
        transactMode: t.transact_mode || 'C',
        amount: amt,
        runningBalance: runningBal,
        status: isCancelled ? 'Cancelled' : isPending ? 'Pending Cancellation' : 'Completed',
        statusCode: t.transaction_status,
      }
    })

    const totalReceipts = cashReceipts + transferReceipts
    const totalPayments = cashPayments + transferPayments
    const netDifference = totalReceipts - totalPayments
    const closingBalance = openingBalance + netDifference

    res.json({
      bank: {
        name: bank?.bank_name || null,
      },
      agent: {
        name: user?.name || null,
        userID: user?.userID || null,
      },
      customer: {
        _id: String(customer._id),
        name: customer.name,
        shopName: customer.shop_name || '',
        phone: customer.phone,
        email: customer.email || '',
        address: customer.address || '',
        accountNo: customer.account_no ?? null,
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
    console.error('getCustomerTransactionReport error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to generate customer statement report.' })
  }
}

// ─── Handover Summary ───────────────────────────────────────────────────────
