import crypto from 'crypto'
import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Handover } from '../models/Handover.js'
import { Route } from '../models/Route.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { roundMoney, startsNewCycle, computeReportOpening } from '../utils/schemeOpening.js'
import { toLatLng } from '../utils/geo.js'
import { checkAccountNo, sendIfDuplicateAccount } from '../utils/accountNo.js'
import { deletePhotoIfReplaced, getPhotoUrl, isPhotoKeyOrEmpty } from '../utils/s3.js'
import { isValidEmail, normalizeEmail, verifyEmailVerificationToken } from '../utils/otp.js'
import { sendOnboardingConfirmationEmail } from '../utils/mailer.js'
import { withTxLock } from '../utils/txLock.js'
import { pad2 } from '../utils/date.js'
import { num } from './bank.common.js'
import { emitToBank, emitToAgent } from '../realtime/socket.js'

const DAY_MS = 24 * 60 * 60 * 1000

const sumBy = (rows, type) =>
  rows.filter((row) => row.transact_type === type).reduce((sum, row) => sum + num(row.transact_amt), 0)

const toRouteView = (route) => ({
  _id: String(route._id),
  name: route.name,
  description: route.description || '',
  customerIds: (route.customer_ids || []).map(String),
})

export async function getAgentHome(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const now = Date.now()
  const holdingDays = Math.max(agent.cash_holding_days ?? 1, 1)
  const since = new Date(now - holdingDays * DAY_MS)
  const nowDate = new Date()
  const startOfDay = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 0, 0, 0, 0)
  const endOfDay = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 23, 59, 59, 999)

  const [
    user,
    bank,
    windowRows,
    todayRows,
    todayDocs,
    latestOverallTxDoc,
    initialAssignedCustomers,
    bankSchemes,
    agentRoutes,
  ] = await Promise.all([
    User.findById(req.auth.sub).select('userID name').lean(),
    Bank.findById(agent.bank_id).select('bank_name').lean(),
    Transaction.find({
      agent_id: agent._id,
      transact_mode: 'C',
      transaction_status: { $ne: 'C' },
      handover_status: { $ne: 'handed_over' },
      collect_date: { $gte: since },
    })
      .select('transact_type transact_amt collect_date')
      .lean(),
    Transaction.find({
      agent_id: agent._id,
      transaction_status: { $ne: 'C' },
      collect_date: { $gte: startOfDay, $lte: endOfDay },
    })
      .select('transact_type transact_amt')
      .lean(),
    Transaction.find({ agent_id: agent._id, collect_date: { $gte: startOfDay, $lte: endOfDay } })
      .sort({ collect_date: -1, _id: -1 })
      .limit(100)
      .populate('customer_id', 'name shop_name account_no address phone location')
      .populate('scheme_id', 'scheme_name')
      .lean(),
    Transaction.findOne({ agent_id: agent._id })
      .sort({ collect_date: -1, _id: -1 })
      .populate('customer_id', 'name shop_name account_no address phone location')
      .populate('scheme_id', 'scheme_name')
      .lean(),
    Customer.find({ agent_id: agent._id })
      .select('name shop_name account_no address phone location status is_approved approval_status pending_update')
      .sort({ name: 1 })
      .lean(),
    Scheme.find({ bank_id: agent.bank_id, status: 'A' })
      .select('scheme_name scheme_description receipt_config permitted_operation default_monthly_target')
      .lean(),
    Route.find({ agent_id: agent._id }).sort({ createdAt: 1 }).lean(),
  ])

  let assignedCustomers = initialAssignedCustomers
  // If this agent has no assigned customers, assign only unassigned customers from the same bank
  if (assignedCustomers.length === 0) {
    const unassignedFilter = {
      bank_id: agent.bank_id,
      $or: [{ agent_id: null }, { agent_id: { $exists: false } }],
    }
    const unassignedCustomers = await Customer.find(unassignedFilter)
      .select('name shop_name account_no address phone location status is_approved approval_status pending_update')
      .sort({ name: 1 })
      .limit(10)
      .lean()
    if (unassignedCustomers.length > 0) {
      const ids = unassignedCustomers.map((c) => c._id)
      await Promise.all([
        Customer.updateMany(
          { _id: { $in: ids }, ...unassignedFilter },
          { $set: { agent_id: agent._id } },
        ),
        Transaction.updateMany(
          {
            customer_id: { $in: ids },
            $or: [{ agent_id: null }, { agent_id: { $exists: false } }],
          },
          { $set: { agent_id: agent._id } },
        ),
      ])
      // Re-read: another agent may have claimed some of these customers first.
      assignedCustomers = await Customer.find({ _id: { $in: ids }, agent_id: agent._id })
        .select('name shop_name account_no address phone location status is_approved approval_status pending_update')
        .sort({ name: 1 })
        .lean()
    }
  }

  const held = Math.max(sumBy(windowRows, 'D') - sumBy(windowRows, 'W'), 0)
  const limit = num(agent.cash_holding_limit)
  const oldest = windowRows.reduce((min, row) => Math.min(min, new Date(row.collect_date).getTime()), now)
  const dayNumber = windowRows.length ? Math.min(Math.floor((now - oldest) / DAY_MS) + 1, holdingDays) : 1

  const collected = sumBy(todayRows, 'D')
  const payouts = sumBy(todayRows, 'W')
  const visited = new Set(todayDocs.filter((t) => t.transaction_status !== 'C').map((t) => String(t.customer_id?._id)))

  // Get active customer schemes and latest balances per (customer, scheme)
  const customerIds = assignedCustomers.map((c) => c._id)
  const [customerSchemes, latestTxs] = await Promise.all([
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
  ])

  // Group customer schemes by customer_id
  const custSchemeGroup = new Map()
  customerSchemes.forEach((cs) => {
    const cid = String(cs.customer_id)
    if (!custSchemeGroup.has(cid)) custSchemeGroup.set(cid, [])
    custSchemeGroup.get(cid).push(cs)
  })

  // Balance per customer + scheme
  const custSchemeBalanceMap = new Map()
  const custBalanceMap = new Map()
  latestTxs.forEach((row) => {
    const cid = String(row._id.customer_id)
    const sid = String(row._id.scheme_id)
    const key = `${cid}_${sid}`
    const bal = num(row.new_balance)
    if (!custSchemeBalanceMap.has(key)) {
      custSchemeBalanceMap.set(key, bal)
    }
    if (!custBalanceMap.has(cid)) {
      custBalanceMap.set(cid, bal)
    }
  })

  // Format transaction helper
  const formatTxItem = (t) => {
    if (!t) return null
    return {
      _id: String(t._id),
      customerId: t.customer_id?._id ? String(t.customer_id._id) : (t.customer_id ? String(t.customer_id) : null),
      customer: t.customer_id?.name || t.customer_id?.shop_name || null,
      shopName: t.customer_id?.shop_name || '',
      accountNo: t.customer_id?.account_no ?? null,
      phone: t.customer_id?.phone || '',
      address: t.customer_id?.address || '',
      location: toLatLng(t.customer_id?.location),
      scheme: t.scheme_id?.scheme_name ?? null,
      type: t.transact_type,
      mode: t.transact_mode || 'C',
      amount: num(t.transact_amt),
      receiptNo: t.receipt_no,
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
      handedOver: t.handover_status === 'handed_over',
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
  }

  // Calculate month-to-date collections per customer & scheme
  const startOfMonth = new Date()
  startOfMonth.setDate(1)
  startOfMonth.setHours(0, 0, 0, 0)

  const monthDepositAgg = await Transaction.aggregate([
    {
      $match: {
        customer_id: { $in: assignedCustomers.map((c) => c._id) },
        transact_type: 'D',
        transaction_status: { $ne: 'C' },
        collect_date: { $gte: startOfMonth },
      },
    },
    {
      $group: {
        _id: { customer_id: '$customer_id', scheme_id: '$scheme_id' },
        totalCollected: { $sum: { $toDouble: '$transact_amt' } },
      },
    },
  ])

  const custSchemeMonthMap = new Map()
  monthDepositAgg.forEach((row) => {
    const cid = String(row._id.customer_id)
    const sid = String(row._id.scheme_id)
    custSchemeMonthMap.set(`${cid}_${sid}`, row.totalCollected || 0)
  })

  const completedTxItems = todayDocs.map(formatTxItem)
  const lastTransaction = todayDocs.length > 0 ? completedTxItems[0] : formatTxItem(latestOverallTxDoc)

  res.json({
    agent: {
      name: user?.name ?? null,
      userID: user?.userID ?? '',
      phone: agent.phone_no ?? '',
      photoUrl: await getPhotoUrl('agent_photo', agent.agent_photo_url),
      bankName: bank?.bank_name ?? '',
      last_handover_date: agent.last_handover_date ?? null,
    },
    cashHold: {
      held,
      limit,
      utilization: limit > 0 ? Math.min((held / limit) * 100, 999) : 0,
      remaining: Math.max(limit - held, 0),
      dayNumber,
      holdingDays,
    },
    today: { collected, payouts, net: collected - payouts },
    queue: {
      customers: assignedCustomers.length,
      visited: visited.size,
      items: completedTxItems,
    },
    lastTransaction,
    todayTransactions: completedTxItems,
    routes: agentRoutes.map(toRouteView),
    customers: assignedCustomers.map((c) => {
      const cid = String(c._id)
      const schemesForCust = custSchemeGroup.get(cid) || []
      const enrolledSchemes = schemesForCust
        .filter((cs) => cs.scheme_id)
        .map((cs) => {
          const sId = String(cs.scheme_id._id || cs.scheme_id)
          const sBal = custSchemeBalanceMap.get(`${cid}_${sId}`) ?? (cs.scheme_opening_amount != null ? num(cs.scheme_opening_amount) : null)
          const defaultTarget = cs.scheme_id?.default_monthly_target != null ? num(cs.scheme_id.default_monthly_target) : null
          const mTarget = cs.monthly_target != null ? num(cs.monthly_target) : defaultTarget
          const mCollected = custSchemeMonthMap.get(`${cid}_${sId}`) ?? 0
          const mPct = mTarget > 0 ? Math.min(Math.round((mCollected / mTarget) * 100), 100) : 0
          return {
            _id: sId,
            schemeId: sId,
            name: cs.scheme_id.scheme_name,
            schemeName: cs.scheme_id.scheme_name,
            description: cs.scheme_id.scheme_description,
            permittedOperation: cs.scheme_id.permitted_operation || 'A',
            receiptConfig: cs.scheme_id.receipt_config || null,
            balance: sBal,
            monthlyTarget: mTarget,
            collectedMonth: mCollected,
            targetPct: mPct,
          }
        })

      // Primary scheme fallback
      const fallbackTarget = bankSchemes[0]?.default_monthly_target != null ? num(bankSchemes[0].default_monthly_target) : null
      const fallbackCollected = bankSchemes[0] ? (custSchemeMonthMap.get(`${cid}_${String(bankSchemes[0]._id)}`) ?? 0) : 0
      const fallbackPct = fallbackTarget > 0 ? Math.min(Math.round((fallbackCollected / fallbackTarget) * 100), 100) : 0
      const primaryScheme = enrolledSchemes[0] || (bankSchemes[0] ? {
        _id: String(bankSchemes[0]._id),
        schemeId: String(bankSchemes[0]._id),
        name: bankSchemes[0].scheme_name,
        schemeName: bankSchemes[0].scheme_name,
        description: bankSchemes[0].scheme_description,
        permittedOperation: bankSchemes[0].permitted_operation || 'A',
        receiptConfig: bankSchemes[0].receipt_config || null,
        balance: custBalanceMap.get(cid) ?? null,
        monthlyTarget: fallbackTarget,
        collectedMonth: fallbackCollected,
        targetPct: fallbackPct,
      } : null)

      const bal = primaryScheme?.balance ?? (custBalanceMap.get(cid) ?? null)
      const target = primaryScheme?.monthlyTarget ?? 0
      const collectedMo = primaryScheme?.collectedMonth ?? 0
      const targetPct = primaryScheme?.targetPct ?? (target > 0 ? Math.min(Math.round((collectedMo / target) * 100), 100) : 0)

      return {
        _id: cid,
        name: c.name,
        shopName: c.shop_name,
        address: c.address,
        location: toLatLng(c.location),
        phone: c.phone,
        accountNo: c.account_no ?? null,
        balance: bal,
        monthlyTarget: target,
        collectedMonth: collectedMo,
        targetPct,
        schemeId: primaryScheme?.schemeId || null,
        schemeName: primaryScheme?.schemeName || null,
        receiptConfig: primaryScheme?.receiptConfig || null,
        permittedOperation: primaryScheme?.permittedOperation || 'A',
        enrolledSchemes: enrolledSchemes.length > 0 ? enrolledSchemes : (primaryScheme ? [primaryScheme] : []),
        status: c.status || 'A',
        approvalStatus: c.pending_update != null ? 'PENDING_UPDATE' : (c.approval_status || 'APPROVED'),
        isApproved: c.status === 'A' || (c.is_approved === true && c.status !== 'P' && c.status !== 'I' && c.status !== 'R'),
      }
    }).sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })),
    schemes: bankSchemes.map((s) => ({
      _id: String(s._id),
      name: s.scheme_name,
      description: s.scheme_description,
      permittedOperation: s.permitted_operation,
      receiptConfig: s.receipt_config,
      monthlyTarget: s.default_monthly_target != null ? num(s.default_monthly_target) : null,
    })),
  })
}

function formatAgentTransactionResponse(populated, overrides = {}) {
  return {
    _id: String(populated._id),
    receiptNo: populated.receipt_no,
    clientTxId: populated.client_tx_id || null,
    customer: populated.customer_id?.name || populated.customer_id?.shop_name || null,
    shopName: populated.customer_id?.shop_name || '',
    accountNo: populated.customer_id?.account_no ?? null,
    phone: populated.customer_id?.phone || '',
    scheme: populated.scheme_id?.scheme_name || null,
    receiptConfig: populated.scheme_id?.receipt_config || null,
    amount: Number(populated.transact_amt),
    type: populated.transact_type,
    mode: populated.transact_mode,
    openingBalance: overrides.openingBalance ?? num(populated.balance_snapshot?.opening_bal),
    newBalance: overrides.newBalance ?? num(populated.balance_snapshot?.new_balance),
    status: populated.transaction_status,
    at: populated.collect_date,
    transactTime: populated.collect_date,
    transactionTime: populated.collect_date,
  }
}

export async function createAgentTransaction(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub })
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const { customerId, schemeId, amount, type = 'D', mode = 'C', clientTxId } = req.body ?? {}
  const normalizedClientTxId = typeof clientTxId === 'string' && clientTxId.trim() ? clientTxId.trim() : null
  if (normalizedClientTxId && normalizedClientTxId.length > 100) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid client transaction ID.' })
  }
  if (!customerId || !mongoose.isValidObjectId(customerId)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid customer ID is required.' })
  }
  if (schemeId && !mongoose.isValidObjectId(schemeId)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid scheme ID is required.' })
  }
  if (type !== 'D' && type !== 'W') {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Transaction type must be D (Deposit) or W (Withdrawal).' })
  }
  if (mode !== 'C' && mode !== 'T') {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Transaction mode must be C (Cash) or T (Transfer).' })
  }

  const rawAmount = Number(amount)
  const transactAmount = Number.isFinite(rawAmount) ? roundMoney(rawAmount) : NaN
  if (!Number.isFinite(transactAmount) || transactAmount <= 0) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid positive amount is required.' })
  }

  const REPLAY_CONFLICT_MSG = 'Client transaction ID was already used for a different transaction.'
  // A reused clientTxId only counts as a replay when it matches this request's customer, type and amount.
  const isSameReplay = (doc) =>
    String(doc.customer_id?._id ?? doc.customer_id) === String(customerId) &&
    doc.transact_type === type &&
    num(doc.transact_amt) === transactAmount

  // Allow up to 1-day backdating for offline entries; reject future dates and already-handed-over dates.
  const rawClientTime = req.body?.transactTime ?? req.body?.transactionTime ?? req.body?.time
  const now = new Date()
  let txTime = now
  if (rawClientTime != null && rawClientTime !== '') {
    const parsed = new Date(rawClientTime)
    if (isNaN(parsed.getTime())) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid transaction date.' })
    }
    if (parsed.getTime() > now.getTime() + 5 * 60 * 1000) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Transaction date cannot be in the future.' })
    }
    if (parsed.getTime() < now.getTime() - DAY_MS) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Transactions can only be backdated up to 1 day.' })
    }
    if (agent.last_handover_date) {
      const lastHandoverMs = new Date(agent.last_handover_date).getTime()
      let effectiveCutoffMs = lastHandoverMs
      // When a handover was confirmed for today, last_handover_date is 23:59:59.999 of today;
      // allow collections made after the latest handover's actual confirmed_at timestamp.
      if (lastHandoverMs > now.getTime()) {
        const latestHandover = await Handover.findOne({ agent_id: agent._id })
          .sort({ confirmed_at: -1 })
          .select('confirmed_at')
          .lean()
        effectiveCutoffMs = latestHandover?.confirmed_at
          ? new Date(latestHandover.confirmed_at).getTime()
          : lastHandoverMs
      }
      if (parsed.getTime() <= effectiveCutoffMs) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Transaction date falls within an already confirmed handover period.' })
      }
    }
    txTime = parsed
  }

  // Verify customer belongs to this agent
  const customer = await Customer.findOne({ _id: customerId, agent_id: agent._id })
  if (!customer) {
    return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found or not assigned to you.' })
  }

  if (normalizedClientTxId) {
    const existing = await Transaction.findOne({
      agent_id: agent._id,
      client_tx_id: normalizedClientTxId,
    })
      .populate('customer_id', 'name shop_name account_no phone address')
      .populate('scheme_id', 'scheme_name scheme_description receipt_config')
      .lean()
    if (existing) {
      if (!isSameReplay(existing)) return res.status(HTTP_STATUS.CONFLICT).json({ message: REPLAY_CONFLICT_MSG })
      return res.status(HTTP_STATUS.OK).json({
        message: 'Transaction already recorded.',
        idempotent: true,
        transaction: formatAgentTransactionResponse(existing),
      })
    }
  }

  // Check customer status and bank approval. Old records may have no status, so read it the way the bank screens do.
  const status = customer.status ?? (customer.is_approved !== false ? 'A' : 'P')
  if (status !== 'A') {
    if (status === 'P' || customer.is_approved === false) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: `Customer "${customer.name}" enrollment is pending bank approval. Transactions are enabled once approved by the bank.`,
      })
    }
    if (status === 'I') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: `Customer "${customer.name}" is currently deactivated. Please contact the branch to reactivate account.`,
      })
    }
    if (status === 'R') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: `Customer "${customer.name}" enrollment was rejected by the bank.`,
      })
    }
  }

  // Scheme verification: verify customer is enrolled in this scheme and scheme belongs to agent's bank
  let finalSchemeId = schemeId
  let activeScheme

  const enrolledCustomerSchemes = await CustomerScheme.find({ customer_id: customerId }).populate('scheme_id').lean()

  if (finalSchemeId) {
    activeScheme = await Scheme.findOne({ _id: finalSchemeId, bank_id: agent.bank_id, status: 'A' }).lean()
    if (!activeScheme) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Selected scheme does not exist or is inactive.' })
    if (enrolledCustomerSchemes.length > 0) {
      const isEnrolled = enrolledCustomerSchemes.some((cs) => String(cs.scheme_id?._id || cs.scheme_id) === String(finalSchemeId))
      if (!isEnrolled) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          message: `Customer is not enrolled in scheme '${activeScheme.scheme_name}'. Only customer's enrolled schemes are available for transactions.`,
        })
      }
    }
  } else {
    if (enrolledCustomerSchemes.length > 0 && enrolledCustomerSchemes[0].scheme_id) {
      activeScheme = enrolledCustomerSchemes[0].scheme_id
      finalSchemeId = activeScheme._id
    } else {
      activeScheme = await Scheme.findOne({ bank_id: agent.bank_id, status: 'A' }).lean()
      if (!activeScheme) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No active scheme found.' })
      finalSchemeId = activeScheme._id
    }
  }

  if (type === 'W' && activeScheme && activeScheme.permitted_operation === 'S') {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({
      message: `Withdrawals are not permitted for scheme '${activeScheme.scheme_name}' (Deposit Only).`,
    })
  }

  const result = await withTxLock(`${customerId}_${finalSchemeId}`, async (holdsLease) => {
    const lastTx = await Transaction.findOne({
      customer_id: customerId,
      scheme_id: finalSchemeId,
      transaction_status: { $ne: 'C' },
    })
      .sort({ collect_date: -1, _id: -1 })
      .lean()

    // The running balance comes from the newest row, so an entry older than it would be left out of the balance.
    if (lastTx && txTime < lastTx.collect_date) {
      return {
        errorStatus: HTTP_STATUS.BAD_REQUEST,
        errorMessage: 'This entry is earlier than the latest entry for this customer and scheme.',
      }
    }

    const { reset_opening_monthly: resetMonthly } = (await Scheme.findById(finalSchemeId).select('reset_opening_monthly').lean()) ?? {}

    let openingBal = null
    if (startsNewCycle(lastTx?.collect_date, txTime, resetMonthly)) {
      openingBal = 0
    } else if (lastTx && lastTx.balance_snapshot?.new_balance != null) {
      openingBal = roundMoney(Number(lastTx.balance_snapshot.new_balance))
    } else {
      const custScheme = enrolledCustomerSchemes.find(
        (cs) => String(cs.scheme_id?._id || cs.scheme_id) === String(finalSchemeId),
      )
      if (custScheme && custScheme.scheme_opening_amount != null) {
        openingBal = roundMoney(Number(custScheme.scheme_opening_amount))
      }
    }

    if (openingBal == null) {
      return {
        errorStatus: HTTP_STATUS.BAD_REQUEST,
        errorMessage: 'No ledger balance on record for this scheme.',
      }
    }

    // STRICT WITHDRAWAL BALANCE CHECK
    if (type === 'W' && transactAmount > openingBal) {
      return {
        errorStatus: HTTP_STATUS.BAD_REQUEST,
        errorMessage: `Withdrawal amount (₹${transactAmount.toLocaleString('en-IN')}) exceeds available ledger balance (₹${openingBal.toLocaleString('en-IN')}).`,
      }
    }

    const newBalance =
      type === 'D'
        ? roundMoney(openingBal + transactAmount)
        : Math.max(roundMoney(openingBal - transactAmount), 0)
    const makeReceiptNo = () => `REC-${txTime.getFullYear()}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`
    const txPayload = {
      bank_id: agent.bank_id,
      customer_id: customerId,
      agent_id: agent._id,
      scheme_id: finalSchemeId,
      transact_amt: transactAmount,
      transact_type: type,
      transaction_status: 'A',
      transact_mode: mode,
      balance_snapshot: {
        opening_bal: openingBal,
        new_balance: newBalance,
      },
      collect_date: txTime,
      ...(normalizedClientTxId && { client_tx_id: normalizedClientTxId }),
    }

    if (!holdsLease()) throw new Error('Transaction lock was lost before the write; nothing was saved.')
    let transaction
    let idempotentHit = false
    try {
      transaction = await Transaction.create({ ...txPayload, receipt_no: makeReceiptNo() })
    } catch (err) {
      if (err?.code === 11000 && (err?.keyPattern?.client_tx_id || String(err?.message || '').includes('client_tx_id'))) {
        transaction = await Transaction.findOne({ agent_id: agent._id, client_tx_id: normalizedClientTxId })
        if (!transaction) throw err
        if (!isSameReplay(transaction)) return { errorStatus: HTTP_STATUS.CONFLICT, errorMessage: REPLAY_CONFLICT_MSG }
        idempotentHit = true
      } else if (err?.code === 11000 && (err?.keyPattern?.receipt_no || String(err?.message || '').includes('receipt_no'))) {
        transaction = await Transaction.create({ ...txPayload, receipt_no: makeReceiptNo() })
      } else {
        throw err
      }
    }

    return { transaction, openingBal, newBalance, idempotentHit }
  })

  if (result.errorStatus) {
    return res.status(result.errorStatus).json({ message: result.errorMessage })
  }

  const { transaction, openingBal, newBalance, idempotentHit } = result

  const populated = await Transaction.findById(transaction._id)
    .populate('customer_id', 'name shop_name account_no phone address')
    .populate('scheme_id', 'scheme_name scheme_description receipt_config')
    .lean()

  if (!idempotentHit) {
    const payload = {
      transactionId: String(transaction._id),
      receiptNo: transaction.receipt_no,
      agentId: String(agent._id),
      type: transaction.transaction_type,
      amount: num(transaction.amount),
    }
    emitToBank(agent.bank_id, 'transaction:created', payload)
    emitToAgent(agent._id, 'transaction:created', payload)
  }

  res.status(idempotentHit ? HTTP_STATUS.OK : HTTP_STATUS.CREATED).json({
    message: idempotentHit
      ? 'Transaction already recorded.'
      : 'Transaction successfully processed and recorded.',
    ...(idempotentHit && { idempotent: true }),
    transaction: formatAgentTransactionResponse(populated, {
      openingBalance: openingBal,
      newBalance,
    }),
  })
}

export async function onboardCustomer(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub })
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const agentUser = await User.findById(req.auth.sub).select('name userID').lean()

  const {
    name,
    phone,
    email = '',
    emailVerificationToken,
    shopName,
    address,
    category,
    schemeId,
    schemeIds,
    schemeTargets,
    schemes,
    latitude,
    longitude,
    customerPhotoUrl = null,
    shopPhotoUrl = null,
    accountNo: rawAccountNo,
    routeId = null,
  } = req.body ?? {}

  if (typeof name !== 'string' || !name.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Customer full name is required.' })
  }
  if (typeof phone !== 'string' || !phone.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid contact phone number is required.' })
  }
  if (typeof shopName !== 'string' || !shopName.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Business or trade name is required.' })
  }
  if (typeof address !== 'string' || !address.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Customer address cannot be null or empty.' })
  }

  let normalizedEmail = ''
  if (email !== undefined && email !== null) {
    if (typeof email !== 'string') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Email must be a string.' })
    }
    normalizedEmail = normalizeEmail(email)
    if (normalizedEmail && !isValidEmail(normalizedEmail)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
  }
  const isEmailVerified = Boolean(
    normalizedEmail &&
    verifyEmailVerificationToken(emailVerificationToken, {
      email: normalizedEmail,
      purpose: 'customer_onboard',
      requestedBy: req.auth.sub,
    }),
  )

  const toFiniteNumber = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN)
  const hasLat = latitude !== undefined && latitude !== null && String(latitude).trim() !== ''
  const hasLng = longitude !== undefined && longitude !== null && String(longitude).trim() !== ''
  let coordinates = null
  if (hasLat || hasLng) {
    const lat = toFiniteNumber(latitude)
    const lng = toFiniteNumber(longitude)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS latitude is required.' })
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS longitude is required.' })
    }
    coordinates = [lng, lat]
  }
  if (typeof category !== 'string' || !category.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Customer category is required.' })
  }

  if (!isPhotoKeyOrEmpty('customer_photo', customerPhotoUrl) || !isPhotoKeyOrEmpty('shop_photo', shopPhotoUrl)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Photos must be uploaded images.' })
  }

  const accountNo = typeof rawAccountNo === 'string' ? rawAccountNo.trim() : ''
  if (!/^[A-Za-z0-9-]{1,20}$/.test(accountNo)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Account number is required: 1-20 letters, digits or hyphens.' })
  }
  // Optional route: must be one of this agent's routes; omitted means the customer stays unassigned
  let route = null
  if (routeId) {
    if (!mongoose.isValidObjectId(routeId)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid route selected.' })
    }
    route = await Route.findOne({ _id: routeId, agent_id: agent._id }).lean()
    if (!route) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Selected route was not found.' })
  }

  // 2. Resolve selected schemes and their individual monthly targets before any writes
  let targetSchemeIds = []
  if (Array.isArray(schemeIds) && schemeIds.length > 0) {
    targetSchemeIds = schemeIds.filter(Boolean).map(String)
  } else if (schemeId) {
    targetSchemeIds = [String(schemeId)]
  }
  if (targetSchemeIds.length === 0) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'At least one scheme is required.' })
  }
  const targets = targetSchemeIds.map((sId) => {
    const raw = schemeTargets?.[sId]
      ?? (Array.isArray(schemes) ? schemes.find((x) => String(x.schemeId || x._id) === sId)?.monthlyTarget : undefined)
    return { sId, target: toFiniteNumber(raw) }
  })
  if (targets.some(({ target }) => !Number.isFinite(target) || target <= 0)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'A valid monthly target is required for every selected scheme.' })
  }

  // 1. Create the customer document with pending bank authorization status
  let customer
  try {
    customer = await Customer.create({
      agent_id: agent._id,
      bank_id: agent.bank_id,
      name: name.trim(),
      account_no: accountNo,
      shop_name: shopName.trim(),
      phone: phone.trim(),
      email: normalizedEmail,
      email_verified: isEmailVerified,
      email_verified_at: isEmailVerified ? new Date() : null,
      address: address.trim(),
      type: category,
      status: 'P',
      approval_status: 'PENDING_ENROLLMENT',
      is_approved: false,
      ...(coordinates && {
        location: {
          type: 'Point',
          coordinates,
        },
      }),
      customer_photo_url: customerPhotoUrl || null,
      shop_photo_url: shopPhotoUrl || null,
      audit_trail: {
        created_by: req.auth.sub,
        modified_by: req.auth.sub,
      },
    })
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: 'This account number is already used by another customer.' })
    }
    throw err
  }

  // Enroll in each selected scheme with its individual monthly target.
  // Transactions are disabled until the bank approves the customer.
  for (let i = 0; i < targets.length; i++) {
    const { sId, target: indivTarget } = targets[i]

    await CustomerScheme.create({
      customer_id: customer._id,
      scheme_id: sId,
      scheme_opening_amount: 0,
      monthly_target: indivTarget,
      remittance_periodicity: 'D',
      audit_trail: {
        created_by: req.auth.sub,
        modified_by: req.auth.sub,
      },
    })
  }

  if (route) await Route.updateOne({ _id: route._id }, { $addToSet: { customer_ids: customer._id } })

  // 3. Bank Audit Log: Record onboarding event so Bank Admin monitors agent onboarding
  const schemeDocs = await Scheme.find({ _id: { $in: targetSchemeIds } }).select('scheme_name').lean()
  const enrolledSchemeNames = schemeDocs.map((s) => s.scheme_name).join(', ')
  await AuditLog.create({
    bank_id: agent.bank_id,
    collection_name: 'customers',
    document_id: customer._id,
    description: `Customer "${customer.name}" (${customer.shop_name}) onboarded by agent ${agentUser?.name || null} with scheme(s): ${enrolledSchemeNames}`,
    changed_field: 'customer_onboard',
    new_value: {
      name: customer.name,
      shopName: customer.shop_name,
      phone: customer.phone,
      schemes: enrolledSchemeNames,
    },
    updated_by: req.auth.sub,
  })

  if (normalizedEmail) {
    sendOnboardingConfirmationEmail({
      to: normalizedEmail,
      recipientName: customer.name,
      roleLabel: 'Customer',
      organizationName: customer.shop_name,
    }).catch((mailErr) => {
      console.error('Customer onboarding confirmation email failed:', mailErr)
    })
  }

  emitToBank(agent.bank_id, 'customer:approval_pending', {
    customerId: String(customer._id),
    agentId: String(agent._id),
    action: 'enrollment',
  })

  res.status(HTTP_STATUS.CREATED).json({
    message: 'Customer successfully onboarded. Pending bank approval before transactions.',
    customer: {
      _id: String(customer._id),
      name: customer.name,
      shopName: customer.shop_name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      category: customer.type,
      coordinates: customer.location?.coordinates ?? null,
      accountNo: customer.account_no,
      routeId: route ? String(route._id) : null,
      receiptNo: null,
      enrolledSchemes: enrolledSchemeNames,
    },
  })
}

export async function requestTransactionCancellation(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub })
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid transaction ID format.' })
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (!reason) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please provide a valid cancellation reason.' })
    }

    // Same lock as handover confirm, so a request cannot land between the handover's pending check and its snapshot.
    const outcome = await withTxLock(`handover_${agent._id}`, async (holdsLease) => {
      const transaction = await Transaction.findOne({ _id: id, agent_id: agent._id })
      if (!transaction) {
        return { status: HTTP_STATUS.NOT_FOUND, message: 'Transaction not found or not authorized for this agent.' }
      }

      if (transaction.transaction_status === 'C') {
        return { status: HTTP_STATUS.BAD_REQUEST, message: 'This transaction has already been cancelled.' }
      }

      if (transaction.transaction_status === 'P') {
        return { status: HTTP_STATUS.BAD_REQUEST, message: 'Cancellation request is already pending review.' }
      }

      if (transaction.handover_status === 'handed_over') {
        return { status: HTTP_STATUS.BAD_REQUEST, message: 'Transactions included in a handover cannot be requested for cancellation.' }
      }

      const previousStatus = transaction.transaction_status
      transaction.transaction_status = 'P'
      transaction.cancellation_info = {
        cancellation_reason: reason,
        reviewed_by: null,
      }
      if (!holdsLease()) throw new Error('Transaction lock was lost before the write; nothing was saved.')
      await transaction.save()
      return { transaction, previousStatus }
    })
    if (outcome.message) return res.status(outcome.status).json({ message: outcome.message })
    const { transaction, previousStatus } = outcome

    await AuditLog.create({
      bank_id: agent.bank_id,
      collection_name: 'transactions',
      document_id: transaction._id,
      description: `Agent requested transaction cancellation: "${reason}"`,
      changed_field: 'transaction_status',
      previous_value: previousStatus,
      new_value: 'P',
      updated_by: req.auth.sub,
    })

    emitToBank(agent.bank_id, 'transaction:cancellation_updated', {
      transactionId: String(transaction._id),
      receiptNo: transaction.receipt_no,
      status: 'P',
      agentId: String(agent._id),
    })

    res.json({
      message: `Cancellation requested for Receipt #${transaction.receipt_no}. Awaiting bank authorization.`,
      transaction: {
        _id: String(transaction._id),
        receiptNo: transaction.receipt_no,
        status: 'Pending Cancellation',
        statusCode: 'P',
        cancellationReason: reason,
      },
    })
  } catch (error) {
    console.error('Request transaction cancellation error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to process cancellation request.' })
  }
}

export async function withdrawCancellationRequest(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub })
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid transaction ID format.' })
    }

    const transaction = await Transaction.findOne({ _id: id, agent_id: agent._id })
    if (!transaction) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Transaction not found or not authorized for this agent.' })
    }

    if (transaction.transaction_status === 'C') {
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: 'This transaction is already cancelled by the bank.',
        isCancelled: true,
        transaction: {
          _id: String(transaction._id),
          receiptNo: transaction.receipt_no,
          status: 'Cancelled',
          statusCode: 'C',
          cancellationReason: transaction.cancellation_info?.cancellation_reason || null,
        },
      })
    }

    if (transaction.transaction_status !== 'P') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'This transaction does not have an active pending cancellation request.' })
    }

    transaction.transaction_status = 'A'
    const priorReason = transaction.cancellation_info?.cancellation_reason || ''
    transaction.cancellation_info = {
      cancellation_reason: null,
      reviewed_by: null,
    }
    await transaction.save()

    await AuditLog.create({
      bank_id: agent.bank_id,
      collection_name: 'transactions',
      document_id: transaction._id,
      description: `Agent withdrew cancellation request (prior reason: "${priorReason}")`,
      changed_field: 'transaction_status',
      previous_value: 'P',
      new_value: 'A',
      updated_by: req.auth.sub,
    })

    emitToBank(agent.bank_id, 'transaction:cancellation_updated', {
      transactionId: String(transaction._id),
      receiptNo: transaction.receipt_no,
      status: 'A',
      agentId: String(agent._id),
    })

    res.json({
      message: `Cancellation request for Receipt #${transaction.receipt_no} has been cancelled/withdrawn.`,
      transaction: {
        _id: String(transaction._id),
        receiptNo: transaction.receipt_no,
        status: 'Completed',
        statusCode: 'A',
        cancellationReason: null,
      },
    })
  } catch (error) {
    console.error('Withdraw cancellation request error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to withdraw cancellation request.' })
  }
}

export async function getAgentTransactionDetail(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid transaction ID format.' })
    }

    const t = await Transaction.findOne({ _id: id, agent_id: agent._id })
      .populate('customer_id', 'name shop_name account_no address phone location')
      .populate('scheme_id', 'scheme_name')
      .populate('cancellation_info.reviewed_by', 'name userID')
      .lean()

    if (!t) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Transaction not found or not authorized for this agent.' })
    }

    const statusCode = t.transaction_status
    const status =
      statusCode === 'A'
        ? 'Completed'
        : statusCode === 'P'
          ? 'Pending Cancellation'
          : statusCode === 'C'
            ? 'Cancelled'
            : 'Pending'

    res.json({
      transaction: {
        _id: String(t._id),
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
        amount: num(t.transact_amt),
        receiptNo: t.receipt_no,
        statusCode,
        status,
        cancellationReason: t.cancellation_info?.cancellation_reason || null,
        reviewedBy: t.cancellation_info?.reviewed_by?.name || null,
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
        isCompleted: statusCode === 'A',
        isCancelled: statusCode === 'C',
        isPendingCancel: statusCode === 'P',
        handedOver: t.handover_status === 'handed_over',
      },
    })
  } catch (error) {
    console.error('Get agent transaction detail error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to fetch transaction details.' })
  }
}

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

export async function getAgentCustomersList(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const [customers, bankSchemes] = await Promise.all([
      Customer.find({ agent_id: agent._id }).sort({ name: 1 }).lean(),
      Scheme.find({ bank_id: agent.bank_id, status: 'A' })
        .select('scheme_name scheme_description permitted_operation receipt_config')
        .lean(),
    ])

    const customerIds = customers.map((c) => c._id)
    const now = new Date()
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
    const isMonthDeposit = {
      $and: [{ $eq: ['$transact_type', 'D'] }, { $gte: ['$collect_date', monthStart] }],
    }
    // The database sums each customer's history, so only one summary row per customer comes back.
    const [customerSchemes, txTotals, latestBalances] = await Promise.all([
      CustomerScheme.find({ customer_id: { $in: customerIds } }).populate('scheme_id').lean(),
      Transaction.aggregate([
        { $match: { customer_id: { $in: customerIds }, transaction_status: { $ne: 'C' } } },
        {
          $group: {
            _id: '$customer_id',
            totalDeposits: { $sum: { $cond: [{ $eq: ['$transact_type', 'D'] }, { $toDouble: '$transact_amt' }, 0] } },
            totalWithdrawals: { $sum: { $cond: [{ $eq: ['$transact_type', 'W'] }, { $toDouble: '$transact_amt' }, 0] } },
            monthCollections: { $sum: { $cond: [isMonthDeposit, { $toDouble: '$transact_amt' }, 0] } },
            monthTxCount: { $sum: { $cond: [isMonthDeposit, 1, 0] } },
            txCount: { $sum: 1 },
            lastTxDate: { $max: '$collect_date' },
          },
        },
      ]),
      // Latest non-empty balance per customer and scheme, newest entry first.
      Transaction.aggregate([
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
            balance: { $first: '$balance_snapshot.new_balance' },
          },
        },
      ]),
    ])

    const custSchemeGroup = new Map()
    customerSchemes.forEach((cs) => {
      const cid = String(cs.customer_id)
      if (!custSchemeGroup.has(cid)) custSchemeGroup.set(cid, [])
      custSchemeGroup.get(cid).push(cs)
    })

    const schemeBalMap = new Map(
      latestBalances.map((b) => [`${b._id.customer_id}_${b._id.scheme_id}`, Number(b.balance)]),
    )
    const custStatsMap = new Map(txTotals.map(({ _id, ...stats }) => [String(_id), stats]))

    const formattedCustomers = await Promise.all(customers.map(async (c) => {
      const cid = String(c._id)
      const csList = custSchemeGroup.get(cid) || []
      const enrolledSchemes = csList
        .filter((cs) => cs.scheme_id)
        .map((cs) => {
          const sId = String(cs.scheme_id._id || cs.scheme_id)
          const bal = schemeBalMap.get(`${cid}_${sId}`) ?? (cs.scheme_opening_amount != null ? Number(cs.scheme_opening_amount) : null)
          return {
            _id: sId,
            schemeId: sId,
            name: cs.scheme_id.scheme_name,
            schemeName: cs.scheme_id.scheme_name,
            description: cs.scheme_id.scheme_description,
            permittedOperation: cs.scheme_id.permitted_operation || 'A',
            balance: bal,
            monthlyTarget: cs.monthly_target != null ? Number(cs.monthly_target) : null,
          }
        })

      const primaryScheme = enrolledSchemes[0] || (bankSchemes[0] ? {
        _id: String(bankSchemes[0]._id),
        schemeId: String(bankSchemes[0]._id),
        name: bankSchemes[0].scheme_name,
        schemeName: bankSchemes[0].scheme_name,
        description: bankSchemes[0].scheme_description,
        permittedOperation: bankSchemes[0].permitted_operation || 'A',
        balance: null,
        monthlyTarget: null,
      } : null)

      const totalBalance = enrolledSchemes.length > 0
        ? (enrolledSchemes.every((s) => s.balance != null) ? enrolledSchemes.reduce((sum, s) => sum + s.balance, 0) : null)
        : (primaryScheme ? primaryScheme.balance : null)

      const stats = custStatsMap.get(cid) || {
        totalDeposits: 0,
        totalWithdrawals: 0,
        monthCollections: 0,
        monthTxCount: 0,
        txCount: 0,
        lastTxDate: null,
      }

      return {
        _id: cid,
        name: c.name,
        shopName: c.shop_name || '',
        phone: c.phone || '',
        email: c.email || '',
        address: c.address || '',
        location: toLatLng(c.location),
        category: c.type || 'Retail Daily Pigmy (MBS)',
        accountNo: c.account_no ?? null,
        balance: primaryScheme ? primaryScheme.balance : null,
        totalBalance,
        enrolledSchemes: enrolledSchemes.length > 0 ? enrolledSchemes : (primaryScheme ? [primaryScheme] : []),
        enrolledSchemeIds: enrolledSchemes.map((s) => s.schemeId),
        schemeTargets: Object.fromEntries(enrolledSchemes.map((s) => [s.schemeId, s.monthlyTarget])),
        status: c.status || 'A',
        approvalStatus: c.pending_update != null ? 'PENDING_UPDATE' : (c.approval_status || 'APPROVED'),
        isApproved: c.status === 'A' || (c.is_approved === true && c.status !== 'P' && c.status !== 'I' && c.status !== 'R'),
        pendingUpdate: c.pending_update || null,
        customerPhotoUrl: await getPhotoUrl('customer_photo', c.customer_photo_url),
        shopPhotoUrl: await getPhotoUrl('shop_photo', c.shop_photo_url),
        stats,
      }
    }))

    res.json({
      customers: formattedCustomers,
      availableSchemes: bankSchemes.map((s) => ({
        _id: String(s._id),
        name: s.scheme_name,
        description: s.scheme_description,
        permittedOperation: s.permitted_operation,
      })),
    })
  } catch (error) {
    console.error('getAgentCustomersList error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load customer directory.' })
  }
}

export async function createAgentRoute(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const name = String(req.body.name ?? '').trim()
    if (!name) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Route name is required.' })
    const description = String(req.body.description ?? '').trim()

    const route = await Route.create({ agent_id: agent._id, bank_id: agent.bank_id, name, description })
    return res.status(HTTP_STATUS.CREATED).json({ route: toRouteView(route) })
  } catch (error) {
    console.error('createAgentRoute error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.GENERAL.SERVER_ERROR })
  }
}

// Replaces the route's full ordered customer list. Last write wins if two devices save at once.
export async function setAgentRouteCustomers(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid route ID.' })
    }
    const route = await Route.findOne({ _id: id, agent_id: agent._id })
    if (!route) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Route not found.' })

    const customerIds = [...new Set(req.body.customerIds)]
    if (!customerIds.every((cid) => typeof cid === 'string' && mongoose.isValidObjectId(cid))) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid customer ID in route.' })
    }
    const ownedCount = await Customer.countDocuments({ _id: { $in: customerIds }, agent_id: agent._id })
    if (ownedCount !== customerIds.length) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Some customers are not assigned to you.' })
    }

    // A customer belongs to one route at a time: moving them here removes them from the other routes.
    await Route.updateMany(
      { agent_id: agent._id, _id: { $ne: route._id } },
      { $pull: { customer_ids: { $in: customerIds } } },
    )
    route.customer_ids = customerIds
    await route.save()
    return res.json({ route: toRouteView(route) })
  } catch (error) {
    console.error('setAgentRouteCustomers error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.GENERAL.SERVER_ERROR })
  }
}

export async function updateAgentCustomer(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid customer ID.' })
    }

    const customer = await Customer.findOne({ _id: id, agent_id: agent._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found or not assigned to you.' })
    }

    const agentUser = await User.findById(req.auth.sub).select('name userID').lean()

    const { accountNo, category, name, shopName, phone, email, emailVerificationToken, address, enrolledSchemeIds, schemeTargets, latitude, longitude, customerPhotoUrl, shopPhotoUrl } = req.body ?? {}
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

    const pendingUpdateData = {
      account_no: nextAccountNo,
      type: typeof category === 'string' && category.trim() ? category.trim() : customer.type,
      name: name && name.trim() ? name.trim() : customer.name,
      shop_name: shopName !== undefined && shopName.trim() ? shopName.trim() : customer.shop_name,
      phone: phone && phone.trim() ? phone.trim() : customer.phone,
      email: nextEmail,
      email_verified: nextEmail ? (emailChanged ? true : Boolean(customer.email_verified)) : false,
      email_verified_at: nextEmail ? (emailChanged ? new Date() : customer.email_verified_at ?? null) : null,
      address: address !== undefined ? address.trim() : customer.address,
      enrolledSchemeIds: Array.isArray(enrolledSchemeIds) ? enrolledSchemeIds : [],
      schemeTargets: typeof schemeTargets === 'object' && schemeTargets !== null ? schemeTargets : {},
      ...(customerPhotoUrl !== undefined && { customer_photo_url: customerPhotoUrl || null }),
      ...(shopPhotoUrl !== undefined && { shop_photo_url: shopPhotoUrl || null }),
      ...(nextLocation && { location: nextLocation }),
      requested_at: new Date(),
      requested_by: req.auth.sub,
      requested_by_name: agentUser?.name || null,
    }

    const previousPending = customer.pending_update
    customer.pending_update = pendingUpdateData
    customer.approval_status = 'PENDING_UPDATE'
    if (!customer.audit_trail) customer.audit_trail = {}
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    // BANK AUDIT LOG: Records pending customer update so bank admins can review and authorize
    await AuditLog.create({
      bank_id: agent.bank_id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Agent ${agentUser?.name || null} submitted profile changes for "${customer.name}" (${customer.shop_name}) - Awaiting Bank Authorization`,
      changed_field: 'pending_update',
      previous_value: {
        name: customer.name,
        shop_name: customer.shop_name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
      },
      new_value: pendingUpdateData,
      updated_by: req.auth.sub,
    })

    // If the agent superseded an earlier pending photo (not the active customer photo), clean it up from S3.
    void Promise.all([
      previousPending?.customer_photo_url &&
        previousPending.customer_photo_url !== customer.customer_photo_url &&
        deletePhotoIfReplaced(
          'customer_photo',
          previousPending.customer_photo_url,
          pendingUpdateData.customer_photo_url ?? null,
        ),
      previousPending?.shop_photo_url &&
        previousPending.shop_photo_url !== customer.shop_photo_url &&
        deletePhotoIfReplaced(
          'shop_photo',
          previousPending.shop_photo_url,
          pendingUpdateData.shop_photo_url ?? null,
        ),
    ])

    emitToBank(agent.bank_id, 'customer:approval_pending', {
      customerId: String(customer._id),
      agentId: String(agent._id),
      action: 'update',
    })

    res.json({
      message: 'Customer changes submitted successfully. Awaiting bank review and authorization.',
      isPendingApproval: true,
      customer: {
        _id: String(customer._id),
        name: customer.name,
        shopName: customer.shop_name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        accountNo: customer.account_no ?? null,
        approvalStatus: 'PENDING_UPDATE',
        pendingUpdate: pendingUpdateData,
      },
    })
  } catch (error) {
    if (sendIfDuplicateAccount(error, res)) return
    console.error('updateAgentCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to submit customer updates.' })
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

const HANDOVER_HISTORY_LIMIT = 20

/**
 * Transactions not yet covered by a confirmed handover and collected on or before `to`.
 * Legacy rows created before handover_status existed have no field, so match "not handed_over".
 */
async function findPendingHandoverTransactions(agentId, to, session = null, transactionStatus = { $ne: 'C' }) {
  return Transaction.find({
    agent_id: agentId,
    transaction_status: transactionStatus,
    handover_status: { $ne: 'handed_over' },
    collect_date: { $lte: to },
  })
    .select('transact_type transact_mode transact_amt collect_date')
    .session(session)
    .lean()
}

function toLocalIsoDate(dateValue) {
  const d = new Date(dateValue)
  if (Number.isNaN(d.getTime())) return null
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Sums D/W amounts by mode into handover totals and daily cash-in-hand breakdown. */
export function summarizeHandoverTransactions(txRows) {
  let collectedCash = 0, collectedTransfer = 0
  let payoutCash = 0, payoutTransfer = 0
  const byDay = new Map()

  for (const tx of txRows) {
    const amt = Number(tx.transact_amt)
    const dayKey = tx.transact_mode === 'C' ? toLocalIsoDate(tx.collect_date) : null
    if (dayKey && !byDay.has(dayKey)) {
      byDay.set(dayKey, { date: dayKey, collectedCash: 0, payoutCash: 0 })
    }

    if (tx.transact_type === 'D') {
      if (tx.transact_mode === 'C') {
        collectedCash += amt
        if (dayKey) byDay.get(dayKey).collectedCash += amt
      } else {
        collectedTransfer += amt
      }
    } else if (tx.transact_type === 'W') {
      if (tx.transact_mode === 'C') {
        payoutCash += amt
        if (dayKey) byDay.get(dayKey).payoutCash += amt
      } else {
        payoutTransfer += amt
      }
    }
  }

  const dailyBreakdown = Array.from(byDay.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => ({
      date: entry.date,
      collectedCash: entry.collectedCash,
      payoutCash: entry.payoutCash,
      cashInHand: entry.collectedCash - entry.payoutCash,
    }))

  return {
    transactionCount: txRows.length,
    collected: { cash: collectedCash, transfer: collectedTransfer, total: collectedCash + collectedTransfer },
    payouts: { cash: payoutCash, transfer: payoutTransfer, total: payoutCash + payoutTransfer },
    cashInHand: Math.max(collectedCash - payoutCash, 0),
    dailyBreakdown,
  }
}

/**
 * Confirmed handovers whose window overlaps [from, to]. The exact same toDate is excluded
 * so repeat confirms stay idempotent.
 */
async function findOverlappingHandovers(agentId, from, to, session = null) {
  return Handover.find({
    agent_id: agentId,
    from_date: { $lte: to },
    to_date: { $gte: from, $ne: to },
  })
    .select('from_date to_date')
    .sort({ to_date: 1 })
    .session(session)
    .lean()
}

/**
 * GET /api/agent/handover/summary?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD
 * Returns aggregated transaction totals for the requested date window plus
 * the agent's last handover date (for default date population on the client).
 */
export async function getHandoverSummary(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { fromDate, toDate } = req.query
    if (!fromDate || !toDate) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'fromDate and toDate are required (YYYY-MM-DD).' })
    }

    // Parse inclusive date range (local day boundaries, matching getAgentLedger)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid date format (expected YYYY-MM-DD).' })
    }
    const [fy, fm, fd] = fromDate.split('-').map(Number)
    const [ty, tm, td] = toDate.split('-').map(Number)
    const from = new Date(fy, fm - 1, fd, 0, 0, 0, 0)
    const to = new Date(ty, tm - 1, td, 23, 59, 59, 999)
    if (isNaN(from.getTime()) || isNaN(to.getTime()) || from > to) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid date range.' })
    }

    const [user, bank, pendingRows, overlaps, history] = await Promise.all([
      User.findById(req.auth.sub).select('name userID').lean(),
      Bank.findById(agent.bank_id).select('bank_name').lean(),
      findPendingHandoverTransactions(agent._id, to),
      findOverlappingHandovers(agent._id, from, to),
      Handover.find({ agent_id: agent._id })
        .sort({ to_date: -1 })
        .limit(HANDOVER_HISTORY_LIMIT)
        .select('from_date to_date collected payouts cash_in_hand transaction_count confirmed_at')
        .lean(),
    ])

    return res.status(HTTP_STATUS.OK).json({
      fromDate,
      toDate,
      lastHandoverDate: agent.last_handover_date ?? null,
      agentName: user?.name ?? null,
      agentCode: user?.userID ?? '',
      bankName: bank?.bank_name ?? '',
      ...summarizeHandoverTransactions(pendingRows),
      // Un-handed-over cash can always be handed over; overlap only blocks an empty window.
      overlaps: pendingRows.length > 0 ? [] : overlaps,
      history,
    })
  } catch (error) {
    console.error('getHandoverSummary error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to generate handover summary.' })
  }
}

/**
 * POST /api/agent/handover/confirm  { fromDate, toDate } (YYYY-MM-DD)
 * Stores an immutable snapshot of the window's totals as a Handover record and
 * sets agent.last_handover_date to toDate. Repeat confirms for the same toDate
 * return the existing record instead of creating a duplicate.
 */
export async function confirmHandover(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub })
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { fromDate, toDate } = req.body
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(toDate ?? '')) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid fromDate and toDate (YYYY-MM-DD) are required.' })
    }

    const [fy, fm, fd] = fromDate.split('-').map(Number)
    const [ty, tm, td] = toDate.split('-').map(Number)
    const from = new Date(fy, fm - 1, fd, 0, 0, 0, 0)
    const toDayStart = new Date(ty, tm - 1, td, 0, 0, 0, 0)
    const handoverDate = new Date(ty, tm - 1, td, 23, 59, 59, 999)
    if (isNaN(from.getTime()) || isNaN(handoverDate.getTime()) || from > handoverDate) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid date range.' })
    }

    // Serialize confirms per agent so overlap check and snapshot+marking run as one unit.
    const result = await withTxLock(`handover_${agent._id}`, async (holdsLease) => {
      // A cancellation awaiting bank decision could still change the cash total, so block the handover until resolved.
      const pendingCancel = await findPendingHandoverTransactions(agent._id, handoverDate, null, 'P')
      if (pendingCancel.length > 0) return { pendingCancellation: pendingCancel.length }

      const existing = await Handover.findOne({
        agent_id: agent._id,
        $or: [
          { requested_to_date: { $gte: toDayStart, $lte: handoverDate } },
          { requested_to_date: { $exists: false }, to_date: { $gte: toDayStart, $lte: handoverDate } },
        ],
      }).lean()
      if (existing) {
        if (!holdsLease()) throw new Error('Transaction lock was lost before the write; nothing was saved.')
        // Re-run marking and agent pointer update idempotently in case a prior request crashed mid-confirm.
        await Transaction.updateMany(
          {
            agent_id: agent._id,
            transaction_status: { $ne: 'C' },
            handover_status: { $ne: 'handed_over' },
            collect_date: { $lte: existing.to_date },
            ...(existing.confirmed_at ? { created_at: { $lte: existing.confirmed_at } } : {}),
          },
          { $set: { handover_status: 'handed_over', handover_id: existing._id } },
        )
        const confirmedToDate = existing.requested_to_date || existing.to_date
        if (!agent.last_handover_date || new Date(agent.last_handover_date) < new Date(confirmedToDate)) {
          agent.last_handover_date = confirmedToDate
          agent.audit_trail.modified_at = new Date()
          agent.audit_trail.modified_by = req.auth.sub
          await agent.save()
        }
        // Cash collected after the earlier confirm still needs its own handover.
        if ((await findPendingHandoverTransactions(agent._id, handoverDate)).length === 0) {
          return { handover: existing, created: false }
        }
      }

      if (!holdsLease()) throw new Error('Transaction lock was lost before the write; nothing was saved.')
      // Snapshot all unmarked rows up to handoverDate, then record the actual min/max dates covered.
      const rows = await findPendingHandoverTransactions(agent._id, handoverDate)
      let minTime = Infinity
      let maxTime = -Infinity
      for (const r of rows) {
        const t = new Date(r.collect_date).getTime()
        if (t < minTime) minTime = t
        if (t > maxTime) maxTime = t
      }
      const actualFrom = rows.length > 0 ? new Date(minTime) : from
      const actualTo = rows.length > 0 ? new Date(maxTime) : handoverDate

      // Pending cash is never inside an earlier handover, so overlap only blocks an empty window.
      if (rows.length === 0) {
        const overlaps = await findOverlappingHandovers(agent._id, actualFrom, actualTo)
        if (overlaps.length > 0) return { overlaps }
      }

      const totals = summarizeHandoverTransactions(rows)
      const now = new Date()

      // Unique {agent_id, to_date} index rejects a duplicate; the caller maps that to the existing record.
      const [handover] = await Handover.create([{
        agent_id: agent._id,
        bank_id: agent.bank_id,
        from_date: actualFrom,
        to_date: actualTo,
        requested_to_date: handoverDate,
        collected: totals.collected,
        payouts: totals.payouts,
        cash_in_hand: totals.cashInHand,
        transaction_count: totals.transactionCount,
        confirmed_by: req.auth.sub,
        confirmed_at: now,
      }])

      await Transaction.updateMany(
        { _id: { $in: rows.map((r) => r._id) }, handover_status: { $ne: 'handed_over' } },
        { $set: { handover_status: 'handed_over', handover_id: handover._id } }
      )

      agent.last_handover_date = handoverDate
      agent.audit_trail.modified_at = now
      agent.audit_trail.modified_by = req.auth.sub
      await agent.save()

      return {
        handover: {
          _id: String(handover._id),
          from_date: handover.from_date,
          to_date: handover.to_date,
          requested_to_date: handover.requested_to_date,
          collected: handover.collected,
          payouts: handover.payouts,
          cash_in_hand: handover.cash_in_hand,
          transaction_count: handover.transaction_count,
          confirmed_at: handover.confirmed_at,
        },
        created: true,
      }
    })

    if (result.pendingCancellation) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: `Handover cannot be requested while ${result.pendingCancellation} transaction(s) are pending cancellation approval from the bank.`,
      })
    }

    if (result.overlaps) {
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: 'This date range overlaps an existing handover.',
        overlaps: result.overlaps,
      })
    }

    if (result.created) {
      emitToBank(agent.bank_id, 'handover:submitted', {
        handoverId: result.handover._id,
        agentId: String(agent._id),
      })
    }

    return res.status(HTTP_STATUS.OK).json({
      message: result.created ? 'Handover confirmed.' : 'Handover already confirmed.',
      lastHandoverDate: result.handover?.requested_to_date ?? result.handover?.to_date ?? handoverDate,
      handover: result.handover,
    })
  } catch (error) {
    console.error('confirmHandover error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to confirm handover.' })
  }
}
