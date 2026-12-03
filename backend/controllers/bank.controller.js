import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Handover } from '../models/Handover.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { applyEntry, roundMoney, startsNewCycle, computeReportOpening } from '../utils/schemeOpening.js'
import { toLatLng } from '../utils/geo.js'
import { checkAccountNo, sendIfDuplicateAccount } from '../utils/accountNo.js'
import { deletePhotoIfReplaced, getPhotoUrl, isPhotoKeyOrEmpty } from '../utils/s3.js'
import { isValidEmail, normalizeEmail, verifyEmailVerificationToken } from '../utils/otp.js'
import { withTxLock } from '../utils/txLock.js'
import { escapeRegex } from '../utils/regex.js'

const DAY_MS = 24 * 60 * 60 * 1000
const RISK_THRESHOLD = 0.8
const num = (value) => (value == null ? 0 : Number(value.toString()))
const money = (val) => '₹' + Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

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

async function findOwnBank(req, res) {
  const bank = await Bank.findOne({ user_id: req.auth.sub }).lean()
  if (!bank) res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.NO_BANK_LINKED })
  return bank
}

function licenseState(bank) {
  const daysLeft = Math.ceil((new Date(bank.license_expiry).getTime() - Date.now()) / DAY_MS)
  const accountStatus = bank.compliance_status?.account_status
  let status = daysLeft <= 15 ? 'expiring' : 'active'
  if (accountStatus === 'Suspended') status = 'suspended'
  else if (accountStatus === 'Grace') status = 'grace'
  return { daysLeft, status }
}

// Signed cash an agent still holds: cash deposits minus withdrawals within the holding window.
async function agentHoldings(bankId) {
  const agents = await Agent.find({ bank_id: bankId }).populate('user_id', 'userID name').lean()
  const holdings = await Promise.all(
    agents.map(async (agent) => {
      const since = new Date(Date.now() - Math.max(agent.cash_holding_days, 1) * DAY_MS)
      const [row] = await Transaction.aggregate([
        {
          $match: {
            agent_id: agent._id,
            transact_mode: 'C',
            transaction_status: { $ne: 'C' },
            handover_status: { $ne: 'handed_over' },
            collect_date: { $gte: since },
          },
        },
        {
          $group: {
            _id: null,
            held: {
              $sum: {
                $cond: [
                  { $eq: ['$transact_type', 'D'] },
                  { $toDouble: '$transact_amt' },
                  { $multiply: [-1, { $toDouble: '$transact_amt' }] },
                ],
              },
            },
          },
        },
      ])
      const limit = num(agent.cash_holding_limit)
      const held = Math.max(row?.held ?? 0, 0)
      return {
        _id: String(agent._id),
        agentCode: agent.user_id?.userID ?? String(agent._id).slice(-6).toUpperCase(),
        name: agent.user_id?.name ?? 'Unknown agent',
        photoUrl: await getPhotoUrl('agent_photo', agent.agent_photo_url),
        holdingDays: agent.cash_holding_days,
        held,
        limit,
        ratio: limit > 0 ? held / limit : 0,
      }
    }),
  )
  return holdings
}

export async function getDashboard(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { startOfDay, endOfDay } = parseDateBounds(req.query.date)

    const [today, todayModes, pending, holdings, owner, recentHandovers] = await Promise.all([
      Transaction.aggregate([
        {
          $match: {
            bank_id: bank._id,
            collect_date: { $gte: startOfDay, $lte: endOfDay },
            transaction_status: { $ne: 'C' },
          },
        },
        {
          $group: {
            _id: '$transact_type',
            total: { $sum: { $toDouble: '$transact_amt' } },
            count: { $sum: 1 },
            agents: { $addToSet: '$agent_id' },
          },
        },
      ]),
      Transaction.aggregate([
        {
          $match: {
            bank_id: bank._id,
            collect_date: { $gte: startOfDay, $lte: endOfDay },
            transaction_status: { $ne: 'C' },
          },
        },
        {
          $group: {
            _id: '$transact_mode',
            totalDeposits: {
              $sum: {
                $cond: [{ $eq: ['$transact_type', 'D'] }, { $toDouble: '$transact_amt' }, 0],
              },
            },
            totalWithdrawals: {
              $sum: {
                $cond: [{ $eq: ['$transact_type', 'W'] }, { $toDouble: '$transact_amt' }, 0],
              },
            },
            count: { $sum: 1 },
          },
        },
      ]),
      Transaction.aggregate([
        {
          $match: {
            bank_id: bank._id,
            transaction_status: 'P',
            collect_date: { $gte: startOfDay, $lte: endOfDay },
          },
        },
        { $group: { _id: null, total: { $sum: { $toDouble: '$transact_amt' } }, count: { $sum: 1 } } },
      ]),
      agentHoldings(bank._id),
      User.findById(req.auth.sub).select('name').lean(),
      Handover.find({ bank_id: bank._id })
        .sort({ confirmed_at: -1, to_date: -1 })
        .limit(50)
        .populate({
          path: 'agent_id',
          populate: { path: 'user_id', select: 'userID name' },
        })
        .lean(),
    ])

    const byType = Object.fromEntries(today.map((row) => [row._id, row]))
    const deposits = byType.D?.total ?? 0
    const withdrawals = byType.W?.total ?? 0
    const activeToday = new Set(today.flatMap((row) => row.agents.map(String)))
    const overLimit = holdings.filter((agent) => agent.limit > 0 && agent.held > agent.limit)
    const { daysLeft, status } = licenseState(bank)

    const byMode = Object.fromEntries(todayModes.map((row) => [row._id, row]))
    const cashDeposits = byMode.C?.totalDeposits ?? 0
    const cashWithdrawals = byMode.C?.totalWithdrawals ?? 0
    const transferDeposits = byMode.T?.totalDeposits ?? 0
    const transferWithdrawals = byMode.T?.totalWithdrawals ?? 0

    res.json({
      user: { name: owner?.name ?? '', designation: bank.designation ?? null },
      bank: {
        name: bank.bank_name,
        licenseExpiry: bank.license_expiry,
        graceEnd: bank.compliance_status?.grace_period_end ?? null,
        daysLeft,
        status,
      },
      kpis: {
        netCollections: deposits - withdrawals,
        deposits,
        withdrawals,
        transactionCount: (byType.D?.count ?? 0) + (byType.W?.count ?? 0),
        cashMode: {
          net: cashDeposits - cashWithdrawals,
          deposits: cashDeposits,
          withdrawals: cashWithdrawals,
          count: byMode.C?.count ?? 0,
        },
        transferMode: {
          net: transferDeposits - transferWithdrawals,
          deposits: transferDeposits,
          withdrawals: transferWithdrawals,
          count: byMode.T?.count ?? 0,
        },
        totalAgents: holdings.length,
        agentsOnDuty: activeToday.size,
        cashInField: holdings.reduce((sum, agent) => sum + agent.held, 0),
        overLimitCount: overLimit.length,
        maxLimit: Math.max(0, ...holdings.map((agent) => agent.limit)),
        pendingCount: pending[0]?.count ?? 0,
        pendingAmount: pending[0]?.total ?? 0,
      },
      risk: holdings
        .filter((agent) => agent.ratio >= RISK_THRESHOLD)
        .sort((a, b) => b.ratio - a.ratio)
        .slice(0, 5),
      handovers: recentHandovers.map((h) => ({
        _id: String(h._id),
        agentName: h.agent_id?.user_id?.name ?? 'Unknown agent',
        agentCode: h.agent_id?.user_id?.userID ?? '',
        fromDate: h.from_date,
        toDate: h.to_date,
        collectedCash: num(h.collected?.cash),
        payoutCash: num(h.payouts?.cash),
        cashInHand: num(h.cash_in_hand),
        transactionCount: h.transaction_count ?? 0,
        confirmedAt: h.confirmed_at,
        bankVerified: Boolean(h.bank_verified),
        bankVerifiedAt: h.bank_verified_at || null,
        bankComment: h.bank_comment || '',
      })),
    })
  } catch (error) {
    console.error('Bank dashboard error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.DASHBOARD_ERROR })
  }
}

export async function listTransactions(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1)
    const pageSize = Math.min(Math.max(Number.parseInt(req.query.pageSize || req.query.limit, 10) || 10, 1), 100)
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : ''
    const filter = { bank_id: bank._id }

    // Status filter: P, A, C
    if (req.query.status && ['P', 'A', 'C'].includes(req.query.status)) {
      filter.transaction_status = req.query.status
    }

    // Type filter: D, W
    if (req.query.type && ['D', 'W'].includes(req.query.type)) {
      filter.transact_type = req.query.type
    }

    // Mode filter: C (Cash), T (Transfer)
    if (req.query.mode && ['C', 'T'].includes(req.query.mode)) {
      filter.transact_mode = req.query.mode
    }

    // Scheme filter
    if (req.query.scheme && mongoose.isValidObjectId(req.query.scheme)) {
      filter.scheme_id = req.query.scheme
    }

    // Agent filter
    if (req.query.agent && mongoose.isValidObjectId(req.query.agent)) {
      filter.agent_id = req.query.agent
    }

    // Date filter: specific date or range
    if (req.query.startDate || req.query.endDate) {
      const dateFilter = {}
      if (req.query.startDate) {
        const start = new Date(req.query.startDate)
        if (!Number.isNaN(start.getTime())) {
          start.setHours(0, 0, 0, 0)
          dateFilter.$gte = start
        }
      }
      if (req.query.endDate) {
        const end = new Date(req.query.endDate)
        if (!Number.isNaN(end.getTime())) {
          end.setHours(23, 59, 59, 999)
          dateFilter.$lte = end
        }
      }
      if (Object.keys(dateFilter).length > 0) {
        filter.collect_date = dateFilter
      }
    } else if (req.query.date) {
      const { startOfDay, endOfDay } = parseDateBounds(req.query.date)
      filter.collect_date = { $gte: startOfDay, $lte: endOfDay }
    } else if (req.query.dateRange === 'today') {
      const { startOfDay, endOfDay } = parseDateBounds('today')
      filter.collect_date = { $gte: startOfDay, $lte: endOfDay }
    } else if (req.query.dateRange === 'week') {
      const pastWeek = new Date(Date.now() - 7 * DAY_MS)
      filter.collect_date = { $gte: pastWeek }
    } else if (req.query.dateRange === 'month') {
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

    const todayStart = new Date()
    todayStart.setHours(0, 0, 0, 0)
    const startOfMonth = new Date(todayStart.getFullYear(), todayStart.getMonth(), 1)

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
      // 1. Total Volume Today (excluding cancelled)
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
      // 2. Pending Cancellations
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
      // 3. Approved Cancellations (MTD / Voided)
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
      // 4. Collector Status
      Agent.find({ bank_id: bank._id }).populate('user_id', 'is_active').lean(),
      // Schemes filter list
      Scheme.find({ bank_id: bank._id }).select('_id scheme_name').lean(),
      // Agents filter list
      Agent.find({ bank_id: bank._id })
        .populate('user_id', 'userID name')
        .select('_id user_id')
        .lean(),
    ])

    // Format summary metrics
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

    const summary = {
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

    const transactions = rows.map((row) => ({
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
    }))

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

    // Atomic status guard so a transaction can only be approved once.
    const updated = await Transaction.findOneAndUpdate(
      { _id: req.params.id, bank_id: bank._id, transaction_status: 'P' },
      { $set: { transaction_status: 'A' } },
      { new: true },
    ).lean()
    if (!updated) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.TRANSACTION.NOT_FOUND_OR_NOT_PENDING })
    }

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'transactions',
      document_id: updated._id,
      description: 'Transaction approved',
      changed_field: 'transaction_status',
      previous_value: 'P',
      new_value: 'A',
      updated_by: req.auth.sub,
    })
    res.json({ id: String(updated._id), status: 'A' })
  } catch (error) {
    console.error('Approve transaction error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.TRANSACTION.APPROVE_FAILED })
  }
}

async function recalculateLaterBalances(cancelledTx) {
  const custId = cancelledTx.customer_id?._id || cancelledTx.customer_id
  const schId = cancelledTx.scheme_id?._id || cancelledTx.scheme_id
  if (!custId || !schId || !cancelledTx.collect_date) return

  const laterTxs = await Transaction.find({
    customer_id: custId,
    scheme_id: schId,
    transaction_status: { $ne: 'C' },
    $or: [
      { collect_date: { $gt: cancelledTx.collect_date } },
      { collect_date: cancelledTx.collect_date, _id: { $gt: cancelledTx._id } },
    ],
  })
    .sort({ collect_date: 1, _id: 1 })
    .select('_id transact_type transact_amt collect_date')
    .lean()

  if (laterTxs.length === 0) return

  const priorTx = await Transaction.findOne({
    customer_id: custId,
    scheme_id: schId,
    transaction_status: { $ne: 'C' },
    $or: [
      { collect_date: { $lt: cancelledTx.collect_date } },
      { collect_date: cancelledTx.collect_date, _id: { $lt: cancelledTx._id } },
    ],
  })
    .sort({ collect_date: -1, _id: -1 })
    .select('collect_date balance_snapshot.new_balance')
    .lean()

  const scheme = await Scheme.findById(schId).select('reset_opening_monthly').lean()
  const resetMonthly = scheme?.reset_opening_monthly

  let runningBal = 0
  if (priorTx && priorTx.balance_snapshot?.new_balance != null) {
    runningBal = roundMoney(num(priorTx.balance_snapshot.new_balance))
  } else {
    const custScheme = await CustomerScheme.findOne({ customer_id: custId, scheme_id: schId })
      .select('scheme_opening_amount')
      .lean()
    runningBal = custScheme?.scheme_opening_amount != null ? roundMoney(num(custScheme.scheme_opening_amount)) : 0
  }

  let prevDate = priorTx?.collect_date
  const ops = laterTxs.map((tx) => {
    const openingBal = startsNewCycle(prevDate, tx.collect_date, resetMonthly) ? 0 : runningBal
    const newBalance = applyEntry(openingBal, tx)
    runningBal = newBalance
    prevDate = tx.collect_date
    return {
      updateOne: {
        filter: { _id: tx._id },
        update: { $set: { 'balance_snapshot.opening_bal': openingBal, 'balance_snapshot.new_balance': newBalance } },
      },
    }
  })

  await Transaction.bulkWrite(ops)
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

    const updated = await withTxLock(`${txMeta.customer_id}_${txMeta.scheme_id}`, async () => {
      const row = await Transaction.findOneAndUpdate(
        { _id: req.params.id, bank_id: bank._id, transaction_status: 'P', handover_status: { $ne: 'handed_over' } },
        {
          $set: {
            transaction_status: 'C',
            'cancellation_info.reviewed_by': req.auth.sub,
            ...(req.body?.reason ? { 'cancellation_info.cancellation_reason': reason } : {}),
          },
        },
        { new: true },
      )
        .populate('customer_id', 'name account_no')
        .populate('scheme_id', 'scheme_name')
        .populate({ path: 'agent_id', select: 'user_id', populate: { path: 'user_id', select: 'name' } })
        .lean()

      if (!row) return null
      try {
        await recalculateLaterBalances(row)
      } catch (err) {
        // Put the entry back to pending so the balances and status never disagree; the admin can retry.
        await Transaction.updateOne(
          { _id: row._id },
          { $set: { transaction_status: 'P', 'cancellation_info.reviewed_by': null } },
        )
        throw err
      }
      return row
    })

    if (!updated) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.TRANSACTION.NOT_FOUND_OR_CANCELLED })
    }

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'transactions',
      document_id: updated._id,
      description: 'Transaction cancellation approved',
      changed_field: 'transaction_status',
      previous_value: 'P',
      new_value: 'C',
      updated_by: req.auth.sub,
    })

    res.json({
      id: String(updated._id),
      status: 'C',
      receiptNo: updated.receipt_no,
      message: `Cancellation approved for receipt ${updated.receipt_no}. Funds reversed.`,
    })
  } catch (error) {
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

    const updated = await Transaction.findOneAndUpdate(
      { _id: req.params.id, bank_id: bank._id, transaction_status: 'P', handover_status: { $ne: 'handed_over' } },
      {
        $set: {
          transaction_status: 'A',
          'cancellation_info.reviewed_by': req.auth.sub,
        },
      },
      { new: true },
    )
      .populate('customer_id', 'name account_no')
      .lean()

    if (!updated) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.TRANSACTION.NOT_FOUND_OR_NOT_PENDING })
    }

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'transactions',
      document_id: updated._id,
      description: 'Transaction cancellation rejected, transaction accepted',
      changed_field: 'transaction_status',
      previous_value: 'P',
      new_value: 'A',
      updated_by: req.auth.sub,
    })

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

const APPROACH_THRESHOLD = 0.85

function buildBankAuditFilter(bankId, dateQuery = null) {
  const filter = {
    bank_id: bankId,
    collection_name: { $in: ['agents', 'customers', 'schemes', 'transactions'] },
  }
  if (dateQuery && Object.keys(dateQuery).length > 0) {
    filter.updated_date = dateQuery
  }
  return filter
}

export async function listAgents(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const baseDate = req.query.date ? new Date(req.query.date) : new Date()
    const targetDate = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate
    const startOfDay = new Date(targetDate)
    startOfDay.setHours(0, 0, 0, 0)
    const endOfDay = new Date(targetDate)
    endOfDay.setHours(23, 59, 59, 999)

    let activeStart = startOfDay
    let activeEnd = endOfDay

    // If no specific date was queried and there are no transactions today in the bank,
    // look for the most recent transaction date so seeded/historical transactions are accurately reflected
    if (!req.query.date) {
      const todayCount = await Transaction.countDocuments({
        bank_id: bank._id,
        collect_date: { $gte: startOfDay, $lte: endOfDay },
      })
      if (todayCount === 0) {
        const latestTx = await Transaction.findOne({ bank_id: bank._id })
          .sort({ collect_date: -1 })
          .select('collect_date')
          .lean()
        if (latestTx?.collect_date) {
          const lDate = new Date(latestTx.collect_date)
          activeStart = new Date(lDate)
          activeStart.setHours(0, 0, 0, 0)
          activeEnd = new Date(lDate)
          activeEnd.setHours(23, 59, 59, 999)
        }
      }
    }

    const agents = await Agent.find({ bank_id: bank._id })
      .populate('user_id', 'userID name email is_active')
      .sort({ 'audit_trail.created_at': 1 })
      .lean()

    const rows = await Promise.all(
      agents.map(async (agent) => {
        const since = new Date(Date.now() - Math.max(agent.cash_holding_days, 1) * DAY_MS)
        const base = { agent_id: agent._id, bank_id: bank._id, transaction_status: { $ne: 'C' } }
        const [cash, today, totalReceipts, customers, recent] = await Promise.all([
          Transaction.aggregate([
            { $match: { ...base, transact_mode: 'C', handover_status: { $ne: 'handed_over' }, collect_date: { $gte: since } } },
            {
              $group: {
                _id: null,
                held: {
                  $sum: {
                    $cond: [
                      { $eq: ['$transact_type', 'D'] },
                      { $toDouble: '$transact_amt' },
                      { $multiply: [-1, { $toDouble: '$transact_amt' }] },
                    ],
                  },
                },
                since: { $min: '$collect_date' },
              },
            },
          ]),
          Transaction.aggregate([
            { $match: { ...base, collect_date: { $gte: activeStart, $lte: activeEnd } } },
            { $group: { _id: '$transact_type', count: { $sum: 1 } } },
          ]),
          Transaction.countDocuments(base),
          Customer.countDocuments({ agent_id: agent._id }),
          Transaction.find({ agent_id: agent._id, bank_id: bank._id })
            .sort({ collect_date: -1, _id: -1 })
            .limit(4)
            .populate('customer_id', 'name account_no')
            .lean(),
        ])

        const limit = num(agent.cash_holding_limit)
        const held = Math.max(cash[0]?.held ?? 0, 0)
        const durationDays =
          held > 0 && cash[0]?.since ? Math.floor((Date.now() - new Date(cash[0].since).getTime()) / DAY_MS) : 0
        const ratio = limit > 0 ? held / limit : 0
        const breached = ratio > 1 || (held > 0 && durationDays > agent.cash_holding_days)
        const todayBy = Object.fromEntries(today.map((row) => [row._id, row.count]))
        const todayDeposits = todayBy.D ?? 0
        const todayWithdrawals = todayBy.W ?? 0
        const todayReceipts = todayDeposits + todayWithdrawals

        const branchName =
          agent.branch_name ||
          (agent.address && agent.address.includes(',') ? agent.address.split(',')[0].trim() : 'Central Market')
        const routeCode = `Route #CM-${(agent.user_id?.userID || String(agent._id)).slice(-2).toUpperCase()}`

        return {
          _id: String(agent._id),
          agentCode: agent.user_id?.userID ?? String(agent._id).slice(-6).toUpperCase(),
          name: agent.user_id?.name ?? 'Unknown agent',
          email: agent.user_id?.email ?? null,
          isActive: agent.user_id?.is_active !== false,
          status: agent.user_id?.is_active === false ? 'suspended' : 'active',
          phone: agent.phone_no,
          address: agent.address,
          branch: branchName,
          route: routeCode,
          photoUrl: await getPhotoUrl('agent_photo', agent.agent_photo_url),
          idType: agent.agent_id_type ?? '',
          idNumber: agent.agent_id_number ?? '',
          idUrl: await getPhotoUrl('agent_id', agent.agent_id_url),
          limit,
          holdingDays: agent.cash_holding_days,
          held,
          excess: Math.max(held - limit, 0),
          ratio,
          durationDays,
          risk: breached ? 'breach' : ratio >= APPROACH_THRESHOLD ? 'warning' : 'safe',
          todayDeposits,
          todayWithdrawals,
          todayReceipts,
          totalReceipts,
          customers,
          passwordResetPending: agent.password_reset_flag === true,
          lastPasswordChange: agent.last_password_change_date ?? null,
          pendingUpdate: agent.pending_update?.requested_at ? agent.pending_update : null,
          printerId: `BT-PRN-${(agent.user_id?.userID || String(agent._id)).slice(-4).toUpperCase()}`,
          gpsPing: `12m ago (${branchName.split(' ')[0] || 'Market'})`,
          recent: recent.map((tx) => ({
            _id: String(tx._id),
            receiptNo: tx.receipt_no,
            type: tx.transact_type,
            status: tx.transaction_status,
            amount: num(tx.transact_amt),
            customer: tx.customer_id?.name ?? 'Unknown customer',
            accountNo: tx.customer_id?.account_no ?? null,
            date: tx.collect_date,
          })),
        }
      }),
    )
    rows.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    const auditFilter = buildBankAuditFilter(bank._id)
    const [recentAuditLogs, recentSettlements] = await Promise.all([
      AuditLog.find(auditFilter)
        .sort({ updated_date: -1 })
        .limit(30)
        .lean(),
      Transaction.find({ bank_id: bank._id, transact_type: 'D' })
        .sort({ collect_date: -1 })
        .limit(20)
        .populate('agent_id', 'user_id')
        .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'userID name' } })
        .lean(),
    ])

    const auditEvents = [
      ...recentAuditLogs.map((log) => ({
        id: String(log._id),
        description: log.description || `Event logged in ${log.collection_name}`,
        timestamp: log.updated_date ? new Date(log.updated_date).toISOString() : new Date().toISOString(),
        date: log.updated_date ? new Date(log.updated_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        time: log.updated_date ? new Date(log.updated_date).toLocaleTimeString('en-GB') : '—',
        source: log.collection_name === 'transactions' ? 'System Core' : log.collection_name === 'customers' ? 'Route Manager' : 'Audit Watchdog',
        type:
          log.description?.toLowerCase().includes('breach') || log.description?.toLowerCase().includes('warn')
            ? 'warning'
            : log.action === 'SUSPEND' ? 'danger' : 'info',
      })),
      ...recentSettlements.map((tx) => ({
        id: String(tx._id),
        description: `Vault Settlement: ${tx.agent_id?.user_id?.userID || tx.agent_id?.user_id?.name || 'Agent'} deposited ${money(tx.transact_amt)} cash to teller #2`,
        timestamp: tx.collect_date ? new Date(tx.collect_date).toISOString() : new Date().toISOString(),
        date: tx.collect_date ? new Date(tx.collect_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        time: tx.collect_date ? new Date(tx.collect_date).toLocaleTimeString('en-GB') : '—',
        source: 'Teller Central',
        type: 'settlement',
      })),
    ].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 30)

    const { daysLeft, status } = licenseState(bank)
    const limits = rows.map((agent) => agent.limit)
    res.json({
      bank: { name: bank.bank_name, licenseExpiry: bank.license_expiry, daysLeft, status },
      summary: {
        totalAgents: rows.length,
        verifiedAgents: rows.filter((agent) => !agent.passwordResetPending).length,
        cashInField: rows.reduce((sum, agent) => sum + agent.held, 0),
        dailyTarget: limits.reduce((sum, value) => sum + value, 0),
        breachCount: rows.filter((agent) => agent.risk === 'breach').length,
        approachingCount: rows.filter((agent) => agent.risk === 'warning').length,
        maxLimit: Math.max(0, ...limits),
        minLimit: limits.length ? Math.min(...limits) : 0,
        maxHoldingDays: Math.max(0, ...rows.map((agent) => agent.holdingDays)),
      },
      agents: rows,
      auditEvents,
    })
  } catch (error) {
    console.error('Bank agents error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.AGENTS_ERROR })
  }
}

export async function updateAgentLimit(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const { limit, holdingDays } = req.body

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id })
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const previousLimit = agent.cash_holding_limit
    const previousDays = agent.cash_holding_days

    if (limit != null && !Number.isNaN(Number(limit))) {
      agent.cash_holding_limit = Number(limit)
    }
    if (holdingDays != null && !Number.isNaN(Number(holdingDays))) {
      agent.cash_holding_days = Math.max(1, Number.parseInt(holdingDays, 10))
    }

    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }

    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      description: `Cash holding parameters updated (limit: ${previousLimit} -> ${agent.cash_holding_limit}, days: ${previousDays} -> ${agent.cash_holding_days})`,
      changed_field: 'cash_holding_limit',
      previous_value: { limit: previousLimit, holdingDays: previousDays },
      new_value: { limit: agent.cash_holding_limit, holdingDays: agent.cash_holding_days },
      updated_by: req.auth.sub,
    })

    res.json({ message: MESSAGES.BANK.AGENT_LIMIT_UPDATE_SUCCESS, agent })
  } catch (error) {
    console.error('Update agent limit error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.AGENT_LIMIT_UPDATE_FAILED })
  }
}

export async function approveAgentUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid agent ID' })
    }

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id })
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }
    if (!agent.pending_update?.requested_at) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No pending update found for this agent' })
    }

    const user = await User.findById(agent.user_id)
    if (!user) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const pending = agent.pending_update
    if (pending.email && pending.email !== user.email) {
      const clash = await User.findOne({ email: pending.email, _id: { $ne: user._id } }).lean()
      if (clash) {
        return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.BANK.EMAIL_IN_USE })
      }
      user.email = pending.email
      user.email_verified = true
      user.email_verified_at = new Date()
    }
    if (pending.name) user.name = pending.name
    user.set('audit_trail.modified_at', new Date())
    await user.save()

    if (pending.phone_no) agent.phone_no = pending.phone_no
    if (pending.address) agent.address = pending.address
    if (pending.agent_id_type !== undefined) agent.agent_id_type = pending.agent_id_type
    if (pending.agent_id_number !== undefined) agent.agent_id_number = pending.agent_id_number
    agent.pending_update = undefined
    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }
    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      action: 'APPROVE',
      description: `Bank approved profile details update for agent ${user.name} (${user.userID})`,
      changed_field: 'pending_update',
      new_value: pending,
      updated_by: req.auth.sub,
    })

    res.json({ message: `Approved profile update for ${user.name}.` })
  } catch (error) {
    console.error('approveAgentUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to approve agent update' })
  }
}

export async function rejectAgentUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid agent ID' })
    }

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id }).populate('user_id', 'name userID')
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }
    if (!agent.pending_update?.requested_at) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No pending update found for this agent' })
    }

    const rejected = agent.pending_update
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Rejected by bank'
    agent.pending_update = undefined
    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }
    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      action: 'REJECT',
      description: `Bank rejected profile details update for agent ${agent.user_id?.name || ''} (${agent.user_id?.userID || ''}): ${reason}`,
      changed_field: 'pending_update',
      previous_value: rejected,
      updated_by: req.auth.sub,
    })

    res.json({ message: `Rejected profile update for ${agent.user_id?.name || 'agent'}.` })
  } catch (error) {
    console.error('rejectAgentUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject agent update' })
  }
}

// Applies only the fields present in req.agentUpdate (validated by validateUpdateAgent).
export async function updateAgent(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const agent = await Agent.findOne({ _id: id, bank_id: bank._id })
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const TRACKED_FIELDS = [
      'address', 'phone_no', 'agent_id_type', 'agent_id_number',
      'agent_photo_url', 'agent_id_url', 'cash_holding_limit', 'cash_holding_days',
    ]
    const previous = Object.fromEntries(TRACKED_FIELDS.map((key) => [key, agent[key]]))
    const changes = {}

    for (const key of TRACKED_FIELDS) {
      const value = req.agentUpdate[key]
      if (value !== undefined) {
        agent[key] = value
        changes[key] = value
      }
    }
    const changedFields = Object.keys(changes)
    if (!changedFields.length) {
      return res.json({ message: MESSAGES.BANK.AGENT_UPDATE_SUCCESS, agent })
    }

    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }

    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      description: `Agent details updated (${changedFields.join(', ')})`,
      changed_field: changedFields.join(','),
      previous_value: Object.fromEntries(changedFields.map((key) => [key, previous[key]])),
      new_value: Object.fromEntries(changedFields.map((key) => [key, changes[key]])),
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('agent_photo', previous.agent_photo_url, agent.agent_photo_url),
      deletePhotoIfReplaced('agent_id', previous.agent_id_url, agent.agent_id_url),
    ])

    res.json({ message: MESSAGES.BANK.AGENT_UPDATE_SUCCESS, agent })
  } catch (error) {
    console.error('Update agent error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.AGENT_UPDATE_FAILED })
  }
}

export async function setAgentSuspension(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const { suspend, reason } = req.body ?? {}
    if (typeof suspend !== 'boolean') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'suspend must be a boolean (true or false)' })
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : ''
    if (!trimmedReason) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: `Reason is required to ${suspend ? 'suspend' : 'reactivate'} an agent.`,
      })
    }

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id }).populate('user_id', 'userID name email is_active')
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const nextStatus = suspend ? 'Suspended' : 'Active'
    const previousActive = agent.user_id?.is_active !== false
    const previousStatus = previousActive ? 'Active' : 'Suspended'

    // Update User is_active
    if (agent.user_id?._id) {
      await User.updateOne(
        { _id: agent.user_id._id },
        { $set: { is_active: !suspend, 'audit_trail.modified_at': new Date() } },
      )
    }

    // Update Agent status & audit
    agent.status = nextStatus
    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }
    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      action: suspend ? 'SUSPEND' : 'ACTIVATE',
      description: `${agent.user_id?.name || 'Agent'} (${agent.user_id?.userID || ''}) was ${suspend ? 'suspended' : 'reactivated'}: ${trimmedReason}`,
      changed_field: 'status',
      previous_value: previousStatus,
      new_value: nextStatus,
      updated_by: req.auth.sub,
    })

    const customerCount = await Customer.countDocuments({ agent_id: agent._id, bank_id: bank._id })

    res.json({
      message: `Agent ${agent.user_id?.name || ''} has been ${suspend ? 'suspended' : 'reactivated'} successfully.`,
      agent: {
        _id: String(agent._id),
        name: agent.user_id?.name,
        agentCode: agent.user_id?.userID,
        isActive: !suspend,
        status: nextStatus.toLowerCase(),
        customers: customerCount,
      },
    })
  } catch (error) {
    console.error('Set agent suspension error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to update agent status' })
  }
}

export async function listAgentCustomers(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id }).populate('user_id', 'userID name').lean()
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const customers = await Customer.find({ agent_id: id, bank_id: bank._id })
      .select('_id name shop_name phone address location type')
      .sort({ name: 1 })
      .lean()

    res.json({
      agent: {
        _id: String(agent._id),
        name: agent.user_id?.name || 'Unknown agent',
        agentCode: agent.user_id?.userID || '',
      },
      customers: customers.map((c) => ({
        _id: String(c._id),
        name: c.name,
        shopName: c.shop_name || '',
        phone: c.phone || '',
        address: c.address || '',
        location: toLatLng(c.location),
        type: c.type || 'Retail',
      })),
      total: customers.length,
    })
  } catch (error) {
    console.error('List agent customers error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load agent customers' })
  }
}

export async function reallocateAgentCustomers(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { sourceAgentId, targetAgentId, customerIds, reason } = req.body ?? {}

    if (!mongoose.isValidObjectId(sourceAgentId) || !mongoose.isValidObjectId(targetAgentId)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid source and destination agent IDs are required' })
    }

    if (String(sourceAgentId) === String(targetAgentId)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Destination agent must be different from source agent' })
    }

    const [sourceAgent, targetAgent] = await Promise.all([
      Agent.findOne({ _id: sourceAgentId, bank_id: bank._id }).populate('user_id', 'userID name is_active').lean(),
      Agent.findOne({ _id: targetAgentId, bank_id: bank._id }).populate('user_id', 'userID name is_active status').lean(),
    ])

    if (!sourceAgent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Source agent not found in your bank' })
    }
    if (!targetAgent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Destination agent not found in your bank' })
    }

    // Target agent must be active
    const targetIsActive = targetAgent.user_id?.is_active !== false
    if (!targetIsActive) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Cannot reallocate customers to a suspended agent' })
    }

    // Determine filter for customers to update
    const filter = { agent_id: sourceAgent._id, bank_id: bank._id }
    if (Array.isArray(customerIds) && customerIds.length > 0) {
      const validIds = customerIds.filter((cid) => mongoose.isValidObjectId(cid))
      if (validIds.length === 0) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No valid customer IDs provided' })
      }
      filter._id = { $in: validIds }
    }

    const now = new Date()
    const updateResult = await Customer.updateMany(filter, {
      $set: {
        agent_id: targetAgent._id,
        'audit_trail.modified_at': now,
        'audit_trail.modified_by': req.auth.sub,
      },
    })

    const count = updateResult.modifiedCount

    const justification = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Customer route reallocation'

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: targetAgent._id,
      action: 'REALLOCATE',
      description: `Reallocated ${count} customer(s) from ${sourceAgent.user_id?.name || 'Source Agent'} (${sourceAgent.user_id?.userID || ''}) to ${targetAgent.user_id?.name || 'Target Agent'} (${targetAgent.user_id?.userID || ''}). Note: ${justification}`,
      changed_field: 'agent_id',
      previous_value: String(sourceAgent._id),
      new_value: String(targetAgent._id),
      updated_by: req.auth.sub,
    })

    const [remainingSource, newTargetCount] = await Promise.all([
      Customer.countDocuments({ agent_id: sourceAgent._id, bank_id: bank._id }),
      Customer.countDocuments({ agent_id: targetAgent._id, bank_id: bank._id }),
    ])

    res.json({
      message: `Successfully reallocated ${count} customer(s) to ${targetAgent.user_id?.name || 'target agent'}.`,
      reallocatedCount: count,
      sourceAgent: { _id: String(sourceAgent._id), remainingCustomers: remainingSource },
      targetAgent: { _id: String(targetAgent._id), totalCustomers: newTargetCount },
    })
  } catch (error) {
    console.error('Reallocate agent customers error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to reallocate customers' })
  }
}

export async function createAgent(req, res) {
  const { user: userInput, agent: agentInput, emailVerificationToken } = req.newAgent
  const actor = req.auth.sub
  let user
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    if (
      !verifyEmailVerificationToken(emailVerificationToken, {
        email: userInput.email,
        purpose: 'agent_onboard',
        requestedBy: actor,
      })
    ) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Please verify the agent email address with OTP before onboarding.',
        errors: { 'user.email': 'Email verification via OTP is required' },
      })
    }

    const clash = await User.findOne({
      $or: [{ email: userInput.email }, { userID: userInput.userID }],
    })
      .collation({ locale: 'en', strength: 2 })
      .lean()
    if (clash) {
      const field = clash.email?.toLowerCase() === userInput.email ? 'email' : 'userID'
      const label = field === 'email' ? 'Email' : 'User ID'
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: `${label} is already in use`,
        errors: { [`user.${field}`]: `${label} is already in use` },
      })
    }

    user = await User.create({
      userID: userInput.userID,
      name: userInput.name,
      email: userInput.email,
      email_verified: true,
      email_verified_at: new Date(),
      password_hash: await bcrypt.hash(userInput.password, 12),
      role: 'Agent',
    })

    const agent = await Agent.create({
      ...agentInput,
      user_id: user._id,
      bank_id: bank._id,
      password_reset_flag: true,
      audit_trail: { created_by: actor, modified_by: actor },
    })

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      description: 'Agent added',
      changed_field: 'agent',
      new_value: { userID: user.userID, bank_id: String(bank._id) },
      updated_by: actor,
    })

    res.status(HTTP_STATUS.CREATED).json({ agent: { _id: String(agent._id), userID: user.userID, name: user.name } })
  } catch (error) {
    // Without a transaction, remove the login record so no orphan user remains.
    if (user) await User.deleteOne({ _id: user._id }).catch(() => {})
    if (error?.code === 11000) {
      const field = Object.keys(error.keyPattern ?? {})[0]
      const labels = { userID: 'User ID', email: 'Email' }
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: `${labels[field] ?? 'A value'} is already in use`,
        errors: field in labels ? { [`user.${field}`]: `${labels[field]} is already in use` } : undefined,
      })
    }
    console.error('Create agent error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.CREATE_AGENT_ERROR })
  }
}

export async function listSchemes(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const schemes = await Scheme.find({ bank_id: bank._id }).lean()

    const schemeIds = schemes.map((s) => s._id)
    const [enrolledCounts, txCounts] = await Promise.all([
      CustomerScheme.aggregate([
        { $match: { scheme_id: { $in: schemeIds } } },
        { $group: { _id: '$scheme_id', count: { $sum: 1 } } },
      ]),
      Transaction.aggregate([
        { $match: { scheme_id: { $in: schemeIds }, bank_id: bank._id } },
        { $group: { _id: '$scheme_id', count: { $sum: 1 } } },
      ]),
    ])

    const enrolledMap = Object.fromEntries(enrolledCounts.map((c) => [String(c._id), c.count]))
    const txMap = Object.fromEntries(txCounts.map((c) => [String(c._id), c.count]))

    const result = schemes.map((s) => ({
      ...s,
      _id: String(s._id),
      enrolledCustomersCount: enrolledMap[String(s._id)] || 0,
      activeTransactionsCount: txMap[String(s._id)] || 0,
    }))

    res.json({ schemes: result })
  } catch (error) {
    console.error('List schemes error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.SCHEME.LOAD_FAILED })
  }
}

export async function createScheme(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const {
      scheme_name,
      scheme_description,
      status = 'A',
      permitted_operation = 'A',
      reset_opening_monthly,
      receipt_config = { fields: [] },
    } = req.body

    if (!scheme_name || !scheme_name.trim()) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.SCHEME.NAME_REQUIRED })
    }

    const scheme = await Scheme.create({
      bank_id: bank._id,
      scheme_name: scheme_name.trim(),
      scheme_description: scheme_description?.trim() || '',
      status: ['A', 'S'].includes(status) ? status : 'A',
      permitted_operation: ['A', 'S'].includes(permitted_operation) ? permitted_operation : 'A',
      reset_opening_monthly: reset_opening_monthly === true,
      receipt_config: {
        fields: Array.isArray(receipt_config?.fields) ? receipt_config.fields : [],
      },
    })

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'schemes',
      document_id: scheme._id,
      action: 'CREATE',
      description: `New scheme "${scheme.scheme_name}" created by bank administrator`,
      new_value: scheme.toObject(),
      updated_by: req.auth.sub,
    }).catch(() => null)

    res.status(HTTP_STATUS.CREATED).json({
      message: MESSAGES.SCHEME.CREATE_SUCCESS(scheme.scheme_name),
      scheme: {
        _id: String(scheme._id),
        scheme_name: scheme.scheme_name,
        scheme_description: scheme.scheme_description,
        status: scheme.status,
        permitted_operation: scheme.permitted_operation,
        receipt_config: scheme.receipt_config,
        enrolledCustomersCount: 0,
        activeTransactionsCount: 0,
      },
    })
  } catch (error) {
    console.error('Create scheme error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.SCHEME.CREATE_FAILED })
  }
}

export async function updateScheme(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.SCHEME.INVALID_ID })
    }

    const scheme = await Scheme.findOne({ _id: id, bank_id: bank._id })
    if (!scheme) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.SCHEME.NOT_FOUND })
    }

    const { scheme_name, scheme_description, status, permitted_operation, reset_opening_monthly, receipt_config } = req.body

    const prev = scheme.toObject()
    if (scheme_name !== undefined) scheme.scheme_name = scheme_name.trim()
    if (scheme_description !== undefined) scheme.scheme_description = scheme_description.trim()
    if (status !== undefined && ['A', 'S'].includes(status)) scheme.status = status
    if (permitted_operation !== undefined && ['A', 'S'].includes(permitted_operation)) {
      scheme.permitted_operation = permitted_operation
    }
    if (reset_opening_monthly !== undefined) scheme.reset_opening_monthly = reset_opening_monthly
    if (receipt_config?.fields && Array.isArray(receipt_config.fields)) {
      scheme.receipt_config = receipt_config
    }

    await scheme.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'schemes',
      document_id: scheme._id,
      action: 'UPDATE',
      description: `Scheme "${scheme.scheme_name}" updated by bank administrator`,
      previous_value: prev,
      new_value: scheme.toObject(),
      updated_by: req.auth.sub,
    }).catch(() => null)

    res.json({
      message: MESSAGES.SCHEME.UPDATE_SUCCESS(scheme.scheme_name),
      scheme: {
        _id: String(scheme._id),
        scheme_name: scheme.scheme_name,
        scheme_description: scheme.scheme_description,
        status: scheme.status,
        permitted_operation: scheme.permitted_operation,
        receipt_config: scheme.receipt_config,
      },
    })
  } catch (error) {
    console.error('Update scheme error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.SCHEME.UPDATE_FAILED })
  }
}

export async function deleteScheme(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.SCHEME.INVALID_ID })
    }

    const scheme = await Scheme.findOne({ _id: id, bank_id: bank._id })
    if (!scheme) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.SCHEME.NOT_FOUND })
    }

    const [enrolledCount, txCount] = await Promise.all([
      CustomerScheme.countDocuments({ scheme_id: id }),
      Transaction.countDocuments({ scheme_id: id }),
    ])
    if (enrolledCount > 0 || txCount > 0) {
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: MESSAGES.SCHEME.IN_USE_CONFLICT(scheme.scheme_name),
      })
    }

    const name = scheme.scheme_name
    await Scheme.deleteOne({ _id: id, bank_id: bank._id })

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'schemes',
      document_id: id,
      action: 'DELETE',
      description: `Scheme "${name}" deleted by bank administrator`,
      previous_value: scheme.toObject(),
      updated_by: req.auth.sub,
    }).catch(() => null)

    res.json({ message: MESSAGES.SCHEME.DELETE_SUCCESS(name) })
  } catch (error) {
    console.error('Delete scheme error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.SCHEME.DELETE_FAILED })
  }
}

export async function getAuditEvents(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { startDate, endDate, type } = req.query ?? {}

    const dateQuery = {}
    if (startDate) {
      dateQuery.$gte = new Date(startDate)
    }
    if (endDate) {
      const end = new Date(endDate)
      end.setHours(23, 59, 59, 999)
      dateQuery.$lte = end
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
        date: log.updated_date ? new Date(log.updated_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        time: log.updated_date ? new Date(log.updated_date).toLocaleTimeString('en-GB') : '—',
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
        date: tx.collect_date ? new Date(tx.collect_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        time: tx.collect_date ? new Date(tx.collect_date).toLocaleTimeString('en-GB') : '—',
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

export async function getPendingCustomerApprovalsCount(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const count = await Customer.countDocuments({
      bank_id: bank._id,
      status: { $nin: ['I', 'R'] },
      $or: [
        { status: 'P' },
        { approval_status: { $in: ['PENDING_ENROLLMENT', 'PENDING_UPDATE'] } },
        { pending_update: { $ne: null } },
      ],
    })

    res.json({ count })
  } catch (error) {
    console.error('getPendingCustomerApprovalsCount error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to fetch pending customer approvals count' })
  }
}

export async function listBankCustomers(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const {
      search = '',
      status = 'all',
      approval = 'all',
      agentId = 'all',
      page = 1,
      pageSize = 15,
    } = req.query ?? {}

    // Base query
    const filter = { bank_id: bank._id }

    // Status filter
    if (status && status !== 'all') {
      filter.status = status
    }

    // Approval status filter
    if (approval === 'pending') {
      filter.status = { $nin: ['I', 'R'] }
      filter.$or = [
        { status: 'P' },
        { approval_status: { $in: ['PENDING_ENROLLMENT', 'PENDING_UPDATE'] } },
        { pending_update: { $ne: null } },
      ]
    } else if (approval === 'pending_enrollment') {
      filter.status = { $nin: ['I', 'R', 'A'] }
      filter.$or = [
        { status: 'P' },
        { approval_status: 'PENDING_ENROLLMENT' },
      ]
    } else if (approval === 'pending_update') {
      filter.status = { $nin: ['I', 'R'] }
      filter.$or = [
        { approval_status: 'PENDING_UPDATE' },
        { pending_update: { $ne: null } },
      ]
    }

    // Agent filter
    if (agentId && agentId !== 'all' && mongoose.isValidObjectId(agentId)) {
      filter.agent_id = new mongoose.Types.ObjectId(agentId)
    }

    // Search filter
    if (search && search.trim()) {
      const term = escapeRegex(search.trim())
      const regex = new RegExp(term, 'i')
      filter.$or = [
        { name: regex },
        { shop_name: regex },
        { phone: regex },
        { email: regex },
      ]
    }

    const pg = Math.max(Number(page) || 1, 1)
    const limit = Math.max(Number(pageSize) || 15, 1)
    const skip = (pg - 1) * limit

    const [rawCustomers, totalFiltered, allBankCustomers, bankAgents, bankSchemes] = await Promise.all([
      Customer.aggregate([
        { $match: filter },
        {
          $addFields: {
            _effStatus: {
              $ifNull: [
                '$status',
                { $cond: [{ $ne: ['$is_approved', false] }, 'A', 'P'] },
              ],
            },
            _sortName: { $toLower: { $ifNull: ['$name', ''] } },
          },
        },
        {
          $addFields: {
            _sortBucket: {
              $switch: {
                branches: [
                  {
                    case: { $eq: ['$_effStatus', 'I'] },
                    then: 3,
                  },
                  {
                    case: {
                      $or: [
                        { $eq: ['$_effStatus', 'P'] },
                        {
                          $and: [
                            { $ne: ['$_effStatus', 'A'] },
                            { $eq: ['$approval_status', 'PENDING_ENROLLMENT'] },
                          ],
                        },
                      ],
                    },
                    then: 0,
                  },
                  {
                    case: {
                      $or: [
                        { $eq: ['$approval_status', 'PENDING_UPDATE'] },
                        { $ne: [{ $ifNull: ['$pending_update', null] }, null] },
                      ],
                    },
                    then: 1,
                  },
                ],
                default: 2,
              },
            },
          },
        },
        { $sort: { _sortBucket: 1, _sortName: 1, _id: 1 } },
        { $skip: skip },
        { $limit: limit },
      ]),
      Customer.countDocuments(filter),
      Customer.find({ bank_id: bank._id }).select('status approval_status pending_update is_approved').lean(),
      Agent.find({ bank_id: bank._id })
        .populate('user_id', 'userID name is_active')
        .lean(),
      Scheme.find({ bank_id: bank._id, status: 'A' })
        .select('scheme_name scheme_description permitted_operation')
        .lean(),
    ])

    const customers = await Customer.populate(rawCustomers, {
      path: 'agent_id',
      populate: { path: 'user_id', select: 'userID name is_active status' },
    })

    // KPI Counts across entire bank customer base
    let activeCount = 0
    let pendingApprovalCount = 0
    let pendingUpdateCount = 0
    let inactiveCount = 0
    let rejectedCount = 0

    allBankCustomers.forEach((c) => {
      const st = c.status
      const appSt = c.approval_status
      const hasPendingUpdate = c.pending_update != null

      if (st === 'I') inactiveCount++
      else if (st === 'R') rejectedCount++
      else if (st === 'P' || (st !== 'A' && appSt === 'PENDING_ENROLLMENT')) pendingApprovalCount++
      else if (appSt === 'PENDING_UPDATE' || hasPendingUpdate) pendingUpdateCount++
      else activeCount++
    })

    // Fetch schemes, latest per-(customer, scheme) balances, and per-customer summary totals
    const customerIds = customers.map((c) => c._id)
    const [customerSchemes, latestSchemeBalances, customerTxStats] = await Promise.all([
      CustomerScheme.find({ customer_id: { $in: customerIds } }).populate('scheme_id').lean(),
      customerIds.length > 0
        ? Transaction.aggregate([
            {
              $match: {
                customer_id: { $in: customerIds },
                transaction_status: { $ne: 'C' },
                'balance_snapshot.new_balance': { $ne: null },
              },
            },
            { $sort: { collect_date: -1, _id: -1 } },
            {
              $group: {
                _id: { customer_id: '$customer_id', scheme_id: '$scheme_id' },
                new_balance: { $first: '$balance_snapshot.new_balance' },
              },
            },
          ]).allowDiskUse(true)
        : Promise.resolve([]),
      customerIds.length > 0
        ? Transaction.aggregate([
            { $match: { customer_id: { $in: customerIds }, transaction_status: { $ne: 'C' } } },
            {
              $group: {
                _id: '$customer_id',
                totalDeposits: {
                  $sum: { $cond: [{ $eq: ['$transact_type', 'D'] }, { $toDouble: '$transact_amt' }, 0] },
                },
                totalWithdrawals: {
                  $sum: { $cond: [{ $eq: ['$transact_type', 'W'] }, { $toDouble: '$transact_amt' }, 0] },
                },
                txCount: { $sum: 1 },
                lastTxDate: { $max: '$collect_date' },
              },
            },
          ]).allowDiskUse(true)
        : Promise.resolve([]),
    ])

    const schemeGroup = new Map()
    customerSchemes.forEach((cs) => {
      const cid = String(cs.customer_id)
      if (!schemeGroup.has(cid)) schemeGroup.set(cid, [])
      schemeGroup.get(cid).push(cs)
    })

    const schemeBalMap = new Map()
    latestSchemeBalances.forEach((row) => {
      const key = `${String(row._id.customer_id)}_${String(row._id.scheme_id)}`
      if (!schemeBalMap.has(key) && row.new_balance != null) {
        schemeBalMap.set(key, Number(row.new_balance))
      }
    })

    const txStatsMap = new Map()
    customerTxStats.forEach((row) => {
      txStatsMap.set(String(row._id), {
        totalDeposits: row.totalDeposits || 0,
        totalWithdrawals: row.totalWithdrawals || 0,
        txCount: row.txCount || 0,
        lastTxDate: row.lastTxDate || null,
      })
    })

    const formattedCustomers = (await Promise.all(customers.map(async (c) => {
      const cid = String(c._id)
      const csList = schemeGroup.get(cid) || []
      const enrolledSchemes = csList
        .filter((cs) => cs.scheme_id)
        .map((cs) => {
          const sId = String(cs.scheme_id._id || cs.scheme_id)
          const bal = schemeBalMap.get(`${cid}_${sId}`) ?? (cs.scheme_opening_amount != null ? Number(cs.scheme_opening_amount) : 0)
          const mTarget = cs.monthly_target != null ? Number(cs.monthly_target) : 15000
          return {
            _id: sId,
            schemeId: sId,
            name: cs.scheme_id.scheme_name,
            permittedOperation: cs.scheme_id.permitted_operation || 'A',
            balance: bal,
            monthlyTarget: mTarget,
          }
        })

      const totalBalance = enrolledSchemes.reduce((sum, s) => sum + s.balance, 0)
      const stats = txStatsMap.get(cid) || { totalDeposits: 0, totalWithdrawals: 0, txCount: 0, lastTxDate: null }

      // Formulate effective status and approval status
      const effStatus = c.status || (c.is_approved !== false ? 'A' : 'P')
      const effApproval = c.pending_update != null
        ? 'PENDING_UPDATE'
        : effStatus === 'A'
          ? 'APPROVED'
          : (c.approval_status || (effStatus === 'P' ? 'PENDING_ENROLLMENT' : 'APPROVED'))

      const agentUser = c.agent_id?.user_id
      const assignedAgent = c.agent_id ? {
        _id: String(c.agent_id._id),
        name: agentUser?.name ?? null,
        agentCode: agentUser?.userID ?? null,
        isActive: agentUser?.is_active !== false,
      } : null

      return {
        _id: cid,
        accountNo: c.account_no ?? null,
        name: c.name,
        shopName: c.shop_name || '',
        phone: c.phone || '',
        email: c.email || '',
        address: c.address || '',
        location: toLatLng(c.location),
        type: c.type ?? null,
        status: effStatus,
        approvalStatus: effApproval,
        isApproved: effStatus === 'A' || (c.is_approved === true && effStatus !== 'P' && effStatus !== 'I' && effStatus !== 'R'),
        pendingUpdate: c.pending_update || null,
        customerPhotoUrl: await getPhotoUrl('customer_photo', c.customer_photo_url),
        shopPhotoUrl: await getPhotoUrl('shop_photo', c.shop_photo_url),
        rejectionReason: c.rejection_reason || null,
        deactivationReason: c.deactivation_reason || null,
        createdAt: c.audit_trail?.created_at || c._id.getTimestamp(),
        assignedAgent,
        enrolledSchemes,
        enrolledSchemeIds: enrolledSchemes.map((s) => s.schemeId),
        schemeTargets: Object.fromEntries(enrolledSchemes.map((s) => [s.schemeId, s.monthlyTarget])),
        totalBalance,
        stats,
      }
    }))).sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    const formattedAgents = bankAgents
      .map((ag) => ({
        _id: String(ag._id),
        name: ag.user_id?.name || 'Field Agent',
        agentCode: ag.user_id?.userID || 'AGT',
        isActive: ag.user_id?.is_active !== false,
      }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    res.json({
      customers: formattedCustomers,
      counts: {
        total: allBankCustomers.length,
        active: activeCount,
        pendingEnrollment: pendingApprovalCount,
        pendingUpdate: pendingUpdateCount,
        pendingTotal: pendingApprovalCount + pendingUpdateCount,
        inactive: inactiveCount,
        rejected: rejectedCount,
      },
      agents: formattedAgents,
      availableSchemes: bankSchemes.map((s) => ({
        _id: String(s._id),
        name: s.scheme_name,
        description: s.scheme_description,
        permittedOperation: s.permitted_operation,
      })),
      pagination: {
        page: pg,
        pageSize: limit,
        total: totalFiltered,
        totalPages: Math.ceil(totalFiltered / limit) || 1,
      },
    })
  } catch (error) {
    console.error('listBankCustomers error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load bank customer directory' })
  }
}

export async function approveCustomerEnrollment(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    customer.status = 'A'
    customer.is_approved = true
    customer.approval_status = 'APPROVED'
    customer.approved_by = req.auth.sub
    customer.approved_at = new Date()
    customer.rejection_reason = null
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank authorized and approved onboarding for merchant "${customer.name}" (${customer.shop_name || 'Store'})`,
      changed_field: 'status',
      previous_value: 'P',
      new_value: 'A',
      updated_by: req.auth.sub,
    })

    res.json({ message: `Customer "${customer.name}" enrollment has been approved. Account is now active.`, customer })
  } catch (error) {
    console.error('approveCustomerEnrollment error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to approve customer enrollment' })
  }
}

export async function rejectCustomerEnrollment(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Compliance requirements not fulfilled'

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    customer.status = 'R'
    customer.is_approved = false
    customer.approval_status = 'REJECTED'
    customer.rejection_reason = reason
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank rejected enrollment for merchant "${customer.name}": ${reason}`,
      changed_field: 'status',
      previous_value: customer.status,
      new_value: 'R',
      updated_by: req.auth.sub,
    })

    res.json({ message: 'Customer enrollment rejected.', customer })
  } catch (error) {
    console.error('rejectCustomerEnrollment error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject customer enrollment' })
  }
}

export async function approveCustomerUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    if (!customer.pending_update) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No pending updates found for this customer.' })
    }

    const pu = customer.pending_update
    const oldCustomerPhotoUrl = customer.customer_photo_url ?? null
    const oldShopPhotoUrl = customer.shop_photo_url ?? null
    const oldValues = {
      account_no: customer.account_no,
      type: customer.type,
      name: customer.name,
      shop_name: customer.shop_name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
    }

    if (pu.account_no && pu.account_no !== customer.account_no) {
      const acct = await checkAccountNo(pu.account_no, { currentAccountNo: customer.account_no, customerId: customer._id })
      if (acct.error) return res.status(acct.error.status).json({ message: acct.error.message })
      customer.account_no = acct.value
    }
    if (pu.type !== undefined) customer.type = pu.type
    if (pu.name) customer.name = pu.name
    if (pu.shop_name !== undefined) customer.shop_name = pu.shop_name
    if (pu.phone) customer.phone = pu.phone
    if (pu.email !== undefined) customer.email = pu.email
    if (pu.email_verified !== undefined) customer.email_verified = pu.email_verified
    if (pu.email_verified_at !== undefined) customer.email_verified_at = pu.email_verified_at
    if (pu.address !== undefined) customer.address = pu.address
    if (pu.customer_photo_url !== undefined) customer.customer_photo_url = pu.customer_photo_url
    if (pu.shop_photo_url !== undefined) customer.shop_photo_url = pu.shop_photo_url
    if (pu.location?.coordinates?.length === 2) customer.location = pu.location

    // Handle enrolled schemes if requested with individual monthly targets
    if (Array.isArray(pu.enrolledSchemeIds) && pu.enrolledSchemeIds.length > 0) {
      const currentSchemes = await CustomerScheme.find({ customer_id: customer._id })
      const currentSchemeMap = new Map(currentSchemes.map((cs) => [String(cs.scheme_id), cs]))
      const targetSchemeIdSet = new Set(pu.enrolledSchemeIds.map(String))
      const targetsMap = pu.schemeTargets || {}

      for (const targetId of targetSchemeIdSet) {
        const indivTarget = targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))
          ? Number(targetsMap[targetId])
          : 15000

        if (!currentSchemeMap.has(targetId) && mongoose.isValidObjectId(targetId)) {
          await CustomerScheme.create({
            customer_id: customer._id,
            scheme_id: targetId,
            scheme_opening_amount: 0,
            monthly_target: indivTarget,
            remittance_periodicity: 'D',
            audit_trail: {
              created_by: req.auth.sub,
              modified_by: req.auth.sub,
            },
          })
        } else if (currentSchemeMap.has(targetId)) {
          const existingCs = currentSchemeMap.get(targetId)
          if (targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))) {
            existingCs.monthly_target = indivTarget
            if (!existingCs.audit_trail) existingCs.audit_trail = {}
            existingCs.audit_trail.modified_at = new Date()
            existingCs.audit_trail.modified_by = req.auth.sub
            await existingCs.save()
          }
        }
      }

      for (const cs of currentSchemes) {
        const sId = String(cs.scheme_id)
        if (!targetSchemeIdSet.has(sId)) {
          const hasTx = await Transaction.exists({ customer_id: customer._id, scheme_id: sId })
          if (!hasTx) {
            await CustomerScheme.deleteOne({ _id: cs._id })
          }
        }
      }
    }

    customer.pending_update = null
    customer.approval_status = 'APPROVED'
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank authorized and approved profile updates for "${customer.name}"`,
      changed_field: 'pending_update',
      previous_value: oldValues,
      new_value: pu,
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('customer_photo', oldCustomerPhotoUrl, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', oldShopPhotoUrl, customer.shop_photo_url),
    ])

    res.json({ message: 'Customer profile updates approved and committed.', customer })
  } catch (error) {
    if (sendIfDuplicateAccount(error, res)) return
    console.error('approveCustomerUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to approve customer updates' })
  }
}

export async function rejectCustomerUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Requested edits do not match verified KYC records'

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    const rejectedUpdate = customer.pending_update
    customer.pending_update = null
    customer.approval_status = 'APPROVED'
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank rejected profile changes for "${customer.name}": ${reason}`,
      changed_field: 'pending_update',
      previous_value: rejectedUpdate,
      new_value: null,
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('customer_photo', rejectedUpdate?.customer_photo_url, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', rejectedUpdate?.shop_photo_url, customer.shop_photo_url),
    ])

    res.json({ message: 'Customer changes rejected.', customer })
  } catch (error) {
    console.error('rejectCustomerUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject customer updates' })
  }
}

export async function updateBankCustomer(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    const { accountNo, category, name, shopName, phone, email, emailVerificationToken, address, enrolledSchemeIds, schemeTargets, agentId, latitude, longitude, customerPhotoUrl, shopPhotoUrl } = req.body ?? {}
    if (!isPhotoKeyOrEmpty('customer_photo', customerPhotoUrl) || !isPhotoKeyOrEmpty('shop_photo', shopPhotoUrl)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Photos must be uploaded images.' })
    }

    let nextAccountNo = customer.account_no
    if (accountNo !== undefined) {
      const acct = await checkAccountNo(accountNo, { currentAccountNo: customer.account_no, customerId: customer._id })
      if (acct.error) return res.status(acct.error.status).json({ message: acct.error.message })
      nextAccountNo = acct.value
    }

    const toFiniteNumber = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN)
    const hasLat = latitude !== undefined && latitude !== null && String(latitude).trim() !== ''
    const hasLng = longitude !== undefined && longitude !== null && String(longitude).trim() !== ''
    let nextLocation
    if (hasLat || hasLng) {
      const lat = toFiniteNumber(latitude)
      const lng = toFiniteNumber(longitude)
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS latitude is required.' })
      }
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS longitude is required.' })
      }
      nextLocation = { type: 'Point', coordinates: [lng, lat] }
    }

    const previousEmail = normalizeEmail(customer.email)
    const nextEmail = email !== undefined ? normalizeEmail(email) : previousEmail
    if (nextEmail && !isValidEmail(nextEmail)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
    const emailChanged = email !== undefined && nextEmail !== previousEmail
    if (
      emailChanged &&
      nextEmail &&
      !verifyEmailVerificationToken(emailVerificationToken, {
        email: nextEmail,
        purpose: 'customer_email_change',
        requestedBy: req.auth.sub,
      })
    ) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Please verify the new email address with OTP before saving.',
      })
    }

    const oldDetails = {
      account_no: customer.account_no,
      type: customer.type,
      name: customer.name,
      shop_name: customer.shop_name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      agent_id: String(customer.agent_id),
      customer_photo_url: customer.customer_photo_url ?? null,
      shop_photo_url: customer.shop_photo_url ?? null,
    }

    if (accountNo !== undefined) customer.account_no = nextAccountNo
    if (typeof category === 'string' && category.trim()) customer.type = category.trim()
    if (name && name.trim()) customer.name = name.trim()
    if (shopName !== undefined) customer.shop_name = shopName.trim()
    if (phone && phone.trim()) customer.phone = phone.trim()
    if (email !== undefined) {
      customer.email = nextEmail
      if (emailChanged) {
        customer.email_verified = Boolean(nextEmail)
        customer.email_verified_at = nextEmail ? new Date() : null
      }
    }
    if (address !== undefined) customer.address = address.trim()
    if (customerPhotoUrl !== undefined) customer.customer_photo_url = customerPhotoUrl || null
    if (shopPhotoUrl !== undefined) customer.shop_photo_url = shopPhotoUrl || null
    if (nextLocation) customer.location = nextLocation

    // Agent Reallocation if agentId is passed
    if (agentId && mongoose.isValidObjectId(agentId) && String(agentId) !== String(customer.agent_id)) {
      const targetAgent = await Agent.findOne({ _id: agentId, bank_id: bank._id }).lean()
      if (targetAgent) {
        customer.agent_id = targetAgent._id
      }
    }

    // Sync Customer Schemes with individual monthly targets
    if (Array.isArray(enrolledSchemeIds) && enrolledSchemeIds.length > 0) {
      const currentSchemes = await CustomerScheme.find({ customer_id: customer._id })
      const currentSchemeMap = new Map(currentSchemes.map((cs) => [String(cs.scheme_id), cs]))
      const targetSchemeIdSet = new Set(enrolledSchemeIds.map(String))
      const targetsMap = schemeTargets || {}

      for (const targetId of targetSchemeIdSet) {
        const indivTarget = targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))
          ? Number(targetsMap[targetId])
          : 15000

        if (!currentSchemeMap.has(targetId) && mongoose.isValidObjectId(targetId)) {
          await CustomerScheme.create({
            customer_id: customer._id,
            scheme_id: targetId,
            scheme_opening_amount: 0,
            monthly_target: indivTarget,
            remittance_periodicity: 'D',
            audit_trail: {
              created_by: req.auth.sub,
              modified_by: req.auth.sub,
            },
          })
        } else if (currentSchemeMap.has(targetId)) {
          const existingCs = currentSchemeMap.get(targetId)
          if (targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))) {
            existingCs.monthly_target = indivTarget
            if (!existingCs.audit_trail) existingCs.audit_trail = {}
            existingCs.audit_trail.modified_at = new Date()
            existingCs.audit_trail.modified_by = req.auth.sub
            await existingCs.save()
          }
        }
      }

      for (const cs of currentSchemes) {
        const sId = String(cs.scheme_id)
        if (!targetSchemeIdSet.has(sId)) {
          const hasTx = await Transaction.exists({ customer_id: customer._id, scheme_id: sId })
          if (!hasTx) {
            await CustomerScheme.deleteOne({ _id: cs._id })
          }
        }
      }
    }

    const pendingBeforeDirect = customer.pending_update
    // Direct bank update automatically resolves any pending agent update
    customer.pending_update = null
    customer.approval_status = 'APPROVED'
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank administrator updated master profile for "${customer.name}" (${customer.shop_name})`,
      changed_field: 'master_profile',
      previous_value: oldDetails,
      new_value: {
        name: customer.name,
        shop_name: customer.shop_name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        agent_id: String(customer.agent_id),
        customer_photo_url: customer.customer_photo_url ?? null,
        shop_photo_url: customer.shop_photo_url ?? null,
        enrolledSchemeIds,
      },
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('customer_photo', oldDetails.customer_photo_url, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', oldDetails.shop_photo_url, customer.shop_photo_url),
      deletePhotoIfReplaced('customer_photo', pendingBeforeDirect?.customer_photo_url, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', pendingBeforeDirect?.shop_photo_url, customer.shop_photo_url),
    ])

    res.json({ message: 'Customer details updated successfully.', customer })
  } catch (error) {
    if (sendIfDuplicateAccount(error, res)) return
    console.error('updateBankCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to update customer details' })
  }
}

export async function setBankCustomerStatus(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const { status, reason } = req.body ?? {}
    if (!['A', 'I'].includes(status)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: "Status must be 'A' (Active) or 'I' (Inactive)" })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    const prevStatus = customer.status || 'A'
    customer.status = status
    if (status === 'I') {
      customer.deactivation_reason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Deactivated by bank administrator'
    } else {
      customer.deactivation_reason = null
      customer.is_approved = true
    }
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    const actionText = status === 'I' ? 'deactivated' : 'reactivated'
    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank ${actionText} customer "${customer.name}" (${customer.shop_name}): ${reason || 'Administrative action'}`,
      changed_field: 'status',
      previous_value: prevStatus,
      new_value: status,
      updated_by: req.auth.sub,
    })

    res.json({ message: `Customer has been ${actionText}.`, customer })
  } catch (error) {
    console.error('setBankCustomerStatus error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to update customer status' })
  }
}

export async function reallocateSingleCustomer(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const { targetAgentId, reason } = req.body ?? {}

    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(targetAgentId)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid customer ID and target agent ID are required' })
    }

    const [customer, targetAgent] = await Promise.all([
      Customer.findOne({ _id: id, bank_id: bank._id }).populate({ path: 'agent_id', populate: { path: 'user_id', select: 'name userID' } }),
      Agent.findOne({ _id: targetAgentId, bank_id: bank._id }).populate('user_id', 'name userID is_active status').lean(),
    ])

    if (!customer) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found in your bank' })
    if (!targetAgent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Target agent not found in your bank' })

    const previousAgentName = customer.agent_id?.user_id?.name || 'Previous Agent'
    const targetAgentName = targetAgent.user_id?.name || 'Target Agent'

    customer.agent_id = targetAgent._id
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Customer "${customer.name}" reallocated from ${previousAgentName} to ${targetAgentName}. Reason: ${reason || 'Route rebalance'}`,
      changed_field: 'agent_id',
      previous_value: String(customer.agent_id?._id || ''),
      new_value: String(targetAgent._id),
      updated_by: req.auth.sub,
    })

    res.json({
      message: `Customer "${customer.name}" successfully reallocated to ${targetAgentName}.`,
      customer: {
        _id: String(customer._id),
        name: customer.name,
        agentId: String(targetAgent._id),
      },
    })
  } catch (error) {
    console.error('reallocateSingleCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reallocate customer' })
  }
}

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

    const pad = (n) => String(n).padStart(2, '0')
    const formatD = (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`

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

export async function getMonthlyConsolidatedReport(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const monthRows = await Transaction.aggregate([
      { $match: { bank_id: bank._id, transaction_status: 'A' } },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m', date: '$collect_date', timezone: '+05:30' },
          },
        },
      },
      { $sort: { _id: -1 } },
    ])

    const availableMonths = monthRows
      .map((r) => r._id)
      .filter((m) => /^(\d{4})-(0[1-9]|1[0-2])$/.test(m))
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

    const now = new Date()
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const requestedMonth = typeof req.query.month === 'string' && req.query.month.trim()
      ? req.query.month.trim()
      : (availableMonths[0]?.value || currentMonth)

    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(requestedMonth)
    if (!match) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Invalid month format. Expected YYYY-MM.',
      })
    }

    const monthParam = availableMonths.length > 0 && !availableMonths.some((m) => m.value === requestedMonth)
      ? availableMonths[0].value
      : requestedMonth
    const [, yearStr, monthStr] = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(monthParam)
    const year = Number(yearStr)
    const monthIndex = Number(monthStr) - 1
    const startOfMonth = new Date(year, monthIndex, 1, 0, 0, 0, 0)
    const endOfMonth = new Date(year, monthIndex + 1, 0, 23, 59, 59, 999)

    const monthLabel = startOfMonth.toLocaleDateString('en-IN', {
      month: 'long',
      year: 'numeric',
    })

    const txFilter = {
      bank_id: bank._id,
      transaction_status: 'A',
      collect_date: { $gte: startOfMonth, $lte: endOfMonth },
    }

    let agentName = 'All Agents'
    const agentParam = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : ''
    if (agentParam && agentParam !== 'all' && mongoose.isValidObjectId(agentParam)) {
      txFilter.agent_id = new mongoose.Types.ObjectId(agentParam)
      const matchedAgent = await Agent.findOne({ _id: txFilter.agent_id, bank_id: bank._id })
        .populate('user_id', 'name')
        .lean()
      agentName = matchedAgent?.user_id?.name || 'Selected Agent'
    }

    let schemeName = 'All Schemes'
    const schemeParam = typeof req.query.schemeId === 'string' ? req.query.schemeId.trim() : ''
    if (schemeParam && schemeParam !== 'all' && mongoose.isValidObjectId(schemeParam)) {
      txFilter.scheme_id = new mongoose.Types.ObjectId(schemeParam)
      const matchedScheme = await Scheme.findOne({ _id: txFilter.scheme_id, bank_id: bank._id })
        .select('scheme_name')
        .lean()
      schemeName = matchedScheme?.scheme_name || 'Selected Scheme'
    }

    const txs = await Transaction.find(txFilter)
      .populate('customer_id', 'name shop_name account_no')
      .populate('scheme_id', 'scheme_name')
      .lean()

    const customerMap = new Map()

    for (const t of txs) {
      const cust = t.customer_id
      const custId = cust?._id ? String(cust._id) : 'unknown'
      const schemeId = t.scheme_id?._id ? String(t.scheme_id._id) : 'default'
      const schemeName = t.scheme_id?.scheme_name || 'General'
      const amt = num(t.transact_amt)
      const isDeposit = t.transact_type === 'D'
      const delta = isDeposit ? amt : -amt

      if (!customerMap.has(custId)) {
        customerMap.set(custId, {
          customerId: custId,
          customerName: cust?.name || cust?.shop_name || '—',
          accountNo: cust?.account_no || '—',
          schemesMap: new Map(),
          totalCollected: 0,
        })
      }

      const entry = customerMap.get(custId)
      if (!entry.schemesMap.has(schemeId)) {
        entry.schemesMap.set(schemeId, {
          schemeId,
          schemeName,
          collected: 0,
        })
      }
      const schemeEntry = entry.schemesMap.get(schemeId)
      schemeEntry.collected = roundMoney(schemeEntry.collected + delta)
      entry.totalCollected = roundMoney(entry.totalCollected + delta)
    }

    const rows = Array.from(customerMap.values())
      .sort((a, b) =>
        String(a.accountNo || '').localeCompare(String(b.accountNo || ''), undefined, { numeric: true }) ||
        String(a.customerName || '').localeCompare(String(b.customerName || '')),
      )
      .map((entry, idx) => ({
        serialNumber: idx + 1,
        customerId: entry.customerId,
        customerName: entry.customerName,
        accountNo: entry.accountNo,
        schemes: Array.from(entry.schemesMap.values()).sort((a, b) =>
          a.schemeName.localeCompare(b.schemeName),
        ),
        totalCollected: entry.totalCollected,
      }))

    const grandTotal = roundMoney(rows.reduce((sum, r) => sum + r.totalCollected, 0))

    res.json({
      bankName: bank.bank_name,
      month: monthParam,
      monthLabel,
      availableMonths,
      agentId: agentParam && agentParam !== 'all' ? agentParam : 'all',
      agentName,
      schemeId: schemeParam && schemeParam !== 'all' ? schemeParam : 'all',
      schemeName,
      rows,
      grandTotal,
    })
  } catch (error) {
    console.error('getMonthlyConsolidatedReport error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      message: 'Unable to generate monthly consolidated report.',
    })
  }
}

export async function verifyHandover(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid handover ID.' })
    }

    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 500) : ''

    const handover = await Handover.findOne({ _id: id, bank_id: bank._id })
    if (!handover) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Handover record not found.' })
    }

    const previousState = {
      bank_verified: Boolean(handover.bank_verified),
      bank_comment: handover.bank_comment || '',
    }

    handover.bank_verified = true
    handover.bank_verified_by = req.auth.sub
    handover.bank_verified_at = new Date()
    handover.bank_comment = comment
    await handover.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'Handover',
      document_id: handover._id,
      description: comment
        ? `Bank verified cash handover with comment: "${comment}"`
        : 'Bank verified cash handover',
      changed_field: 'bank_verified',
      previous_value: previousState,
      new_value: {
        bank_verified: true,
        bank_comment: comment,
      },
      updated_by: req.auth.sub,
    })

    res.json({
      message: 'Handover verified and approved.',
      handover: {
        _id: String(handover._id),
        bankVerified: true,
        bankVerifiedAt: handover.bank_verified_at,
        bankComment: handover.bank_comment,
      },
    })
  } catch (error) {
    console.error('verifyHandover error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      message: 'Unable to verify handover.',
    })
  }
}
