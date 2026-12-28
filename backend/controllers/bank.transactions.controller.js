import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { applyEntry, roundMoney, startsNewCycle } from '../utils/schemeOpening.js'
import { sendIfLockBusy, withTxLock } from '../utils/txLock.js'
import { escapeRegex } from '../utils/regex.js'
import { DAY_MS, buildBankAuditFilter, findOwnBank, licenseState, money, num, parseDateBounds } from './bank.common.js'
import { emitToAgent, emitToBank } from '../realtime/socket.js'
import { istDayBounds, istDayKey, istDayStart, istTimeLabel } from '../utils/istDay.js'

// Builds the Mongo filter for the transactions list from the query string. Search also matches customers, agents and receipts.
async function buildTransactionFilter(bank, query) {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : ''
  const filter = { bank_id: bank._id }

  // Status filter: P, A, C
  if (query.status && ['P', 'A', 'C'].includes(query.status)) {
    filter.transaction_status = query.status
  }

  // Type filter: D, W
  if (query.type && ['D', 'W'].includes(query.type)) {
    filter.transact_type = query.type
  }

  // Mode filter: C (Cash), T (Transfer)
  if (query.mode && ['C', 'T'].includes(query.mode)) {
    filter.transact_mode = query.mode
  }

  // Scheme filter
  if (query.scheme && mongoose.isValidObjectId(query.scheme)) {
    filter.scheme_id = query.scheme
  }

  // Agent filter
  if (query.agent && mongoose.isValidObjectId(query.agent)) {
    filter.agent_id = query.agent
  }

  // Date filter: specific date or range
  if (query.startDate || query.endDate) {
    const dateFilter = {}
    if (query.startDate && !Number.isNaN(new Date(query.startDate).getTime())) {
      dateFilter.$gte = istDayBounds(query.startDate).start
    }
    if (query.endDate && !Number.isNaN(new Date(query.endDate).getTime())) {
      dateFilter.$lte = istDayBounds(query.endDate).end
    }
    if (Object.keys(dateFilter).length > 0) {
      filter.collect_date = dateFilter
    }
  } else if (query.date) {
    const { startOfDay, endOfDay } = parseDateBounds(query.date)
    filter.collect_date = { $gte: startOfDay, $lte: endOfDay }
  } else if (query.dateRange === 'today') {
    const { startOfDay, endOfDay } = parseDateBounds('today')
    filter.collect_date = { $gte: startOfDay, $lte: endOfDay }
  } else if (query.dateRange === 'week') {
    const pastWeek = new Date(Date.now() - 7 * DAY_MS)
    filter.collect_date = { $gte: pastWeek }
  } else if (query.dateRange === 'month') {
    const pastMonth = new Date(Date.now() - 30 * DAY_MS)
    filter.collect_date = { $gte: pastMonth }
  }

  if (search) {
    const pattern = new RegExp(escapeRegex(search), 'i')
    const [matchedCustomers, bankAgentRows] = await Promise.all([
      Customer.find({
        bank_id: bank._id,
        $or: [{ name: pattern }, { shop_name: pattern }],
      }).select('_id').lean(),
      Agent.find({ bank_id: bank._id }).select('_id user_id').lean(),
    ])

    const bankUserIds = bankAgentRows.map((a) => a.user_id).filter(Boolean)
    const matchedUsers = bankUserIds.length
      ? await User.find({
          _id: { $in: bankUserIds },
          $or: [{ name: pattern }, { userID: pattern }],
        }).select('_id').lean()
      : []

    const matchedUserIdSet = new Set(matchedUsers.map((u) => String(u._id)))
    const matchedAgentIds = bankAgentRows
      .filter((a) => matchedUserIdSet.has(String(a.user_id)))
      .map((a) => a._id)

    filter.$or = [
      { receipt_no: pattern },
      { customer_id: { $in: matchedCustomers.map((c) => c._id) } },
      { agent_id: { $in: matchedAgentIds } },
    ]
  }
  return filter
}

// The summary cards at the top of the transactions screen.
function summarizeTransactions({ todayStats, pendingStats, approvedCancellationsMTD, totalAgents }) {
  const todayDeposits = todayStats.find((s) => s._id === 'D')?.total || 0
  const todayWithdrawals = todayStats.find((s) => s._id === 'W')?.total || 0
  const todayCount = todayStats.reduce((acc, s) => acc + s.count, 0)

  const pendingCount = pendingStats[0]?.count || 0
  const pendingLocked = pendingStats[0]?.totalLocked || 0
  const pendingOldestDate = pendingStats[0]?.oldest || null
  let oldestMinsAgo = 0
  if (pendingOldestDate) {
    oldestMinsAgo = Math.max(1, Math.round((Date.now() - new Date(pendingOldestDate).getTime()) / (60 * 1000)))
  }

  const mtdVoidedCount = approvedCancellationsMTD[0]?.count || 0
  const mtdTotalReversed = approvedCancellationsMTD[0]?.totalReversed || 0

  const totalAgentCount = totalAgents.length
  const activeAgentCount = totalAgents.filter((a) => a.user_id?.is_active !== false).length

  return {
    totalVolumeToday: {
      count: todayCount,
      deposits: todayDeposits,
      withdrawals: todayWithdrawals,
    },
    pendingCancellations: {
      count: pendingCount,
      lockedAmount: pendingLocked,
      oldestMinsAgo,
    },
    approvedCancellationsMTD: {
      count: mtdVoidedCount,
      totalReversed: mtdTotalReversed,
    },
    collectorStatus: {
      active: activeAgentCount,
      total: totalAgentCount,
      clearingTime: '17:00 IST',
    },
  }
}

// One transaction as the transactions table shows it.
function formatTransactionRow(row) {
  return {
    _id: String(row._id),
    transactId: 'TX-' + String(row._id).slice(-6).toUpperCase(),
    receiptNo: row.receipt_no,
    scheme: row.scheme_id?.scheme_name ?? '—',
    schemeId: row.scheme_id?._id ? String(row.scheme_id._id) : null,
    customer: row.customer_id?.name ?? '—',
    accountNo: row.customer_id?.account_no ?? null,
    customerId: row.customer_id?._id ? String(row.customer_id._id).slice(-4) : '—',
    customerShop: row.customer_id?.shop_name ?? '',
    customerAddress: row.customer_id?.address ?? '',
    customerDetail: [row.customer_id?.shop_name, row.customer_id?.address].filter(Boolean).join(' • '),
    customerPhone: row.customer_id?.phone ?? '',
    agentName: row.agent_id?.user_id?.name ?? '—',
    agentCode: row.agent_id?.user_id?.userID ?? '',
    agentId: row.agent_id?._id ? String(row.agent_id._id) : null,
    amount: num(row.transact_amt),
    type: row.transact_type,
    status: row.transaction_status,
    mode: row.transact_mode,
    collectDate: row.collect_date,
    transactTime: row.collect_date,
    transactionTime: row.collect_date,
    openingBal: num(row.balance_snapshot?.opening_bal),
    newBalance: num(row.balance_snapshot?.new_balance),
    cancellationReason: row.cancellation_info?.cancellation_reason ?? null,
    handedOver: row.handover_status === 'handed_over',
    reviewedBy: row.cancellation_info?.reviewed_by?.name || row.cancellation_info?.reviewed_by?.userID || null,
  }
}

export async function listTransactions(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1)
    const pageSize = Math.min(Math.max(Number.parseInt(req.query.pageSize || req.query.limit, 10) || 10, 1), 100)
    const filter = await buildTransactionFilter(bank, req.query)

    const todayKey = istDayKey(new Date())
    const todayStart = istDayStart(todayKey)
    const startOfMonth = istDayStart(`${todayKey.slice(0, 7)}-01`)

    const [total, rows, todayStats, pendingStats, approvedCancellationsMTD, totalAgents, schemes, bankAgents] = await Promise.all([
      Transaction.countDocuments(filter),
      Transaction.find(filter)
        .sort({ collect_date: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .populate('customer_id', 'name shop_name account_no address phone')
        .populate('scheme_id', 'scheme_name')
        .populate({ path: 'agent_id', select: 'user_id cash_holding_limit', populate: { path: 'user_id', select: 'userID name' } })
        .populate({ path: 'cancellation_info.reviewed_by', select: 'name userID' })
        .lean(),
      // Total volume today (excluding cancelled)
      Transaction.aggregate([
        { $match: { bank_id: bank._id, collect_date: { $gte: todayStart }, transaction_status: { $ne: 'C' } } },
        {
          $group: {
            _id: '$transact_type',
            total: { $sum: { $toDouble: '$transact_amt' } },
            count: { $sum: 1 },
          },
        },
      ]),
      // Pending cancellations
      Transaction.aggregate([
        { $match: { bank_id: bank._id, transaction_status: 'P' } },
        {
          $group: {
            _id: null,
            totalLocked: { $sum: { $toDouble: '$transact_amt' } },
            count: { $sum: 1 },
            oldest: { $min: '$collect_date' },
          },
        },
      ]),
      // Approved cancellations this month
      Transaction.aggregate([
        { $match: { bank_id: bank._id, transaction_status: 'C', collect_date: { $gte: startOfMonth } } },
        {
          $group: {
            _id: null,
            totalReversed: { $sum: { $toDouble: '$transact_amt' } },
            count: { $sum: 1 },
          },
        },
      ]),
      // Collector status
      Agent.find({ bank_id: bank._id }).populate('user_id', 'is_active').lean(),
      // Schemes filter list
      Scheme.find({ bank_id: bank._id }).select('_id scheme_name').lean(),
      // Agents filter list
      Agent.find({ bank_id: bank._id })
        .populate('user_id', 'userID name')
        .select('_id user_id')
        .lean(),
    ])

    const summary = summarizeTransactions({ todayStats, pendingStats, approvedCancellationsMTD, totalAgents })
    const transactions = rows.map(formatTransactionRow)

    const filterOptions = {
      schemes: schemes.map((s) => ({ _id: String(s._id), name: s.scheme_name })),
      agents: bankAgents
        .map((a) => ({
          _id: String(a._id),
          name: a.user_id?.name ?? 'Unknown',
          code: a.user_id?.userID ?? '',
        }))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })),
    }

    const { daysLeft, status } = licenseState(bank)

    res.json({
      bank: { name: bank.bank_name, licenseExpiry: bank.license_expiry, daysLeft, status },
      summary,
      transactions,
      filterOptions,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    })
  } catch (error) {
    console.error('List transactions error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.TRANSACTION.LOAD_FAILED })
  }
}

export async function approveTransaction(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.TRANSACTION.INVALID_ID })
    }

    // The status guard means a transaction is approved once. The status change and its audit row commit together.
    let updated
    try {
      updated = await withTxLock(`transaction_${req.params.id}`, async (session) => {
        const row = await Transaction.findOneAndUpdate(
          { _id: req.params.id, bank_id: bank._id, transaction_status: 'P' },
          { $set: { transaction_status: 'A' } },
          { returnDocument: 'after', session },
        ).lean()
        if (row) {
          await AuditLog.create([{
            bank_id: bank._id,
            collection_name: 'transactions',
            document_id: row._id,
            description: 'Transaction approved',
            changed_field: 'transaction_status',
            previous_value: 'P',
            new_value: 'A',
            updated_by: req.auth.sub,
          }], { session })
        }
        return row
      })
    } catch (err) {
      if (sendIfLockBusy(err, res)) return
      throw err
    }
    if (!updated) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.TRANSACTION.NOT_FOUND_OR_NOT_PENDING })
    }
    emitToAgent(updated.agent_id, 'transaction:status_updated', {
      transactionId: String(updated._id),
      receiptNo: updated.receipt_no,
      status: 'A',
    })
    emitToBank(bank._id, 'transaction:status_updated', {
      transactionId: String(updated._id),
      receiptNo: updated.receipt_no,
      status: 'A',
    })
    res.json({ id: String(updated._id), status: 'A' })
  } catch (error) {
    console.error('Approve transaction error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.TRANSACTION.APPROVE_FAILED })
  }
}

const BALANCE_WRITE_BATCH = 500

// The running balance just before the cancelled entry, and the scheme rule that resets it each month.
async function priorBalanceState(custId, schId, cancelledTx, session) {
  const priorTx = await Transaction.findOne({
    customer_id: custId,
    scheme_id: schId,
    transaction_status: { $ne: 'C' },
    $or: [
      { collect_date: { $lt: cancelledTx.collect_date } },
      { collect_date: cancelledTx.collect_date, _id: { $lt: cancelledTx._id } },
    ],
  })
    .session(session)
    .sort({ collect_date: -1, _id: -1 })
    .select('collect_date balance_snapshot.new_balance')
    .lean()

  const scheme = await Scheme.findById(schId).session(session).select('reset_opening_monthly').lean()

  let runningBal
  if (priorTx && priorTx.balance_snapshot?.new_balance != null) {
    runningBal = roundMoney(num(priorTx.balance_snapshot.new_balance))
  } else {
    const custScheme = await CustomerScheme.findOne({ customer_id: custId, scheme_id: schId })
      .session(session)
      .select('scheme_opening_amount')
      .lean()
    runningBal = custScheme?.scheme_opening_amount != null ? roundMoney(num(custScheme.scheme_opening_amount)) : 0
  }
  return { runningBal, prevDate: priorTx?.collect_date, resetMonthly: scheme?.reset_opening_monthly }
}

// Also recomputes the row itself when it is restored (cancelled rows are excluded above).
export async function recalculateLaterBalances(cancelledTx, session) {
  const custId = cancelledTx.customer_id?._id || cancelledTx.customer_id
  const schId = cancelledTx.scheme_id?._id || cancelledTx.scheme_id
  if (!custId || !schId || !cancelledTx.collect_date) return

  // Entries are streamed and written in batches, so a long history never sits in memory or in one huge write.
  const laterTxs = Transaction.find({
    customer_id: custId,
    scheme_id: schId,
    transaction_status: { $ne: 'C' },
    $or: [
      { collect_date: { $gt: cancelledTx.collect_date } },
      { collect_date: cancelledTx.collect_date, _id: { $gte: cancelledTx._id } },
    ],
  })
    .session(session)
    .sort({ collect_date: 1, _id: 1 })
    .select('_id transact_type transact_amt collect_date')
    .lean()
    .cursor()

  let state = null
  let ops = []
  const flush = async () => {
    if (ops.length === 0) return
    await Transaction.bulkWrite(ops, { session })
    ops = []
  }

  for await (const tx of laterTxs) {
    state ??= await priorBalanceState(custId, schId, cancelledTx, session)
    const openingBal = startsNewCycle(state.prevDate, tx.collect_date, state.resetMonthly) ? 0 : state.runningBal
    const newBalance = applyEntry(openingBal, tx)
    state.runningBal = newBalance
    state.prevDate = tx.collect_date
    ops.push({
      updateOne: {
        filter: { _id: tx._id },
        update: { $set: { 'balance_snapshot.opening_bal': openingBal, 'balance_snapshot.new_balance': newBalance } },
      },
    })
    if (ops.length >= BALANCE_WRITE_BATCH) await flush()
  }
  await flush()
}

export async function cancelTransaction(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.TRANSACTION.INVALID_ID })
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : 'Approved cancellation by bank admin'

    const txMeta = await Transaction.findOne({ _id: req.params.id, bank_id: bank._id })
      .select('customer_id scheme_id')
      .lean()
    if (!txMeta) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.TRANSACTION.NOT_FOUND_OR_CANCELLED })
    }

    const updated = await withTxLock(`${txMeta.customer_id}_${txMeta.scheme_id}`, async (session) => {
      const row = await Transaction.findOneAndUpdate(
        { _id: req.params.id, bank_id: bank._id, transaction_status: 'P', handover_status: { $ne: 'handed_over' } },
        {
          $set: {
            transaction_status: 'C',
            'cancellation_info.reviewed_by': req.auth.sub,
            ...(req.body?.reason ? { 'cancellation_info.cancellation_reason': reason } : {}),
          },
        },
        { returnDocument: 'after', session },
      )
        .populate('customer_id', 'name account_no')
        .populate('scheme_id', 'scheme_name')
        .populate({ path: 'agent_id', select: 'user_id', populate: { path: 'user_id', select: 'name' } })
        .lean()

      if (!row) return null
      // A failure here aborts the whole transaction, so the status change is undone with the balances and the audit row.
      await recalculateLaterBalances(row, session)
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'transactions',
        document_id: row._id,
        description: 'Transaction cancellation approved',
        changed_field: 'transaction_status',
        previous_value: 'P',
        new_value: 'C',
        updated_by: req.auth.sub,
      }], { session })
      return row
    })

    if (!updated) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.TRANSACTION.NOT_FOUND_OR_CANCELLED })
    }

    const agentId = updated.agent_id?._id || updated.agent_id
    const cancelPayload = {
      transactionId: String(updated._id),
      receiptNo: updated.receipt_no,
      status: 'C',
    }
    emitToAgent(agentId, 'transaction:status_updated', cancelPayload)
    emitToBank(bank._id, 'transaction:cancellation_updated', cancelPayload)

    res.json({
      id: String(updated._id),
      status: 'C',
      receiptNo: updated.receipt_no,
      message: `Cancellation approved for receipt ${updated.receipt_no}. Funds reversed.`,
    })
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('Cancel transaction error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.TRANSACTION.CANCEL_FAILED })
  }
}

export async function rejectCancellation(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.TRANSACTION.INVALID_ID })
    }

    let updated
    try {
      updated = await withTxLock(`transaction_${req.params.id}`, async (session) => {
        const row = await Transaction.findOneAndUpdate(
          { _id: req.params.id, bank_id: bank._id, transaction_status: 'P', handover_status: { $ne: 'handed_over' } },
          {
            $set: {
              transaction_status: 'A',
              'cancellation_info.reviewed_by': req.auth.sub,
            },
          },
          { returnDocument: 'after', session },
        ).lean()
        if (row) {
          await AuditLog.create([{
            bank_id: bank._id,
            collection_name: 'transactions',
            document_id: row._id,
            description: 'Transaction cancellation rejected, transaction accepted',
            changed_field: 'transaction_status',
            previous_value: 'P',
            new_value: 'A',
            updated_by: req.auth.sub,
          }], { session })
        }
        return row
      })
    } catch (err) {
      if (sendIfLockBusy(err, res)) return
      throw err
    }
    if (!updated) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.TRANSACTION.NOT_FOUND_OR_NOT_PENDING })
    }

    const rejectPayload = {
      transactionId: String(updated._id),
      receiptNo: updated.receipt_no,
      status: 'A',
    }
    emitToAgent(updated.agent_id, 'transaction:status_updated', rejectPayload)
    emitToBank(bank._id, 'transaction:cancellation_updated', rejectPayload)

    res.json({
      id: String(updated._id),
      status: 'A',
      receiptNo: updated.receipt_no,
      message: `Cancellation rejected. Receipt ${updated.receipt_no} retained as Accepted (A).`,
    })
  } catch (error) {
    console.error('Reject cancellation error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.TRANSACTION.REJECT_FAILED })
  }
}

export async function getPendingCancellationsCount(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const count = await Transaction.countDocuments({
      bank_id: bank._id,
      transaction_status: 'P',
    })

    res.json({ count, pendingCount: count })
  } catch (error) {
    console.error('Get pending cancellations count error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load pending cancellations count.' })
  }
}

export async function getAuditEvents(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { startDate, endDate, type } = req.query ?? {}

    const dateQuery = {}
    if (startDate) {
      dateQuery.$gte = istDayBounds(startDate).start
    }
    if (endDate) {
      dateQuery.$lte = istDayBounds(endDate).end
    }

    const auditFilter = buildBankAuditFilter(bank._id, dateQuery)

    const txFilter = { bank_id: bank._id, transact_type: 'D' }
    if (Object.keys(dateQuery).length > 0) {
      txFilter.collect_date = dateQuery
    }

    const [auditLogs, settlements] = await Promise.all([
      AuditLog.find(auditFilter)
        .sort({ updated_date: -1 })
        .limit(100)
        .populate('updated_by', 'name userID')
        .lean(),
      Transaction.find(txFilter)
        .sort({ collect_date: -1 })
        .limit(50)
        .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'userID name' } })
        .lean(),
    ])

    let events = [
      ...auditLogs.map((log) => ({
        id: String(log._id),
        description: log.description || `Event logged in ${log.collection_name}`,
        timestamp: log.updated_date ? new Date(log.updated_date).toISOString() : new Date().toISOString(),
        date: istDayKey(log.updated_date || new Date()),
        time: log.updated_date ? istTimeLabel(log.updated_date) : '—',
        source: log.collection_name === 'transactions' ? 'System Core' : log.collection_name === 'customers' ? 'Route Manager' : 'Audit Watchdog',
        type:
          log.description?.toLowerCase().includes('breach') || log.description?.toLowerCase().includes('warn')
            ? 'warning'
            : log.action === 'SUSPEND' ? 'danger' : 'info',
        user: log.updated_by?.name || null,
      })),
      ...settlements.map((tx) => ({
        id: String(tx._id),
        description: `Vault Settlement: ${tx.agent_id?.user_id?.userID || tx.agent_id?.user_id?.name || 'Agent'} deposited ${money(tx.transact_amt)} cash to teller #2`,
        timestamp: tx.collect_date ? new Date(tx.collect_date).toISOString() : new Date().toISOString(),
        date: istDayKey(tx.collect_date || new Date()),
        time: tx.collect_date ? istTimeLabel(tx.collect_date) : '—',
        source: 'Teller Central',
        type: 'settlement',
        user: tx.agent_id?.user_id?.name || null,
      })),
    ].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))

    if (type && type !== 'all') {
      events = events.filter((e) => e.type === type)
    }

    res.json({ events })
  } catch (error) {
    console.error('Get audit events error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load audit events' })
  }
}

// --------------------------------------------------------------------------
// Bank Customer Operations, Approvals, & Statement Reports
// --------------------------------------------------------------------------
