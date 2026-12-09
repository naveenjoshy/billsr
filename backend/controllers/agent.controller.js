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

// Gives this agent the bank's unassigned customers (up to 10) when the agent has none yet. Returns the agent's customers.
async function claimUnassignedCustomers(agent, assignedCustomers) {
  if (assignedCustomers.length > 0) return assignedCustomers
  const unassignedFilter = {
    bank_id: agent.bank_id,
    $or: [{ agent_id: null }, { agent_id: { $exists: false } }],
  }
  const unassignedCustomers = await Customer.find(unassignedFilter)
    .select('name shop_name account_no address phone location status is_approved approval_status pending_update')
    .sort({ name: 1 })
    .limit(10)
    .lean()
  if (unassignedCustomers.length === 0) return assignedCustomers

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
  return Customer.find({ _id: { $in: ids }, agent_id: agent._id })
    .select('name shop_name account_no address phone location status is_approved approval_status pending_update')
    .sort({ name: 1 })
    .lean()
}

function formatHomeTransaction(t) {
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

// Latest balance per customer and scheme, and the newest balance per customer (the rows arrive newest first).
function indexLatestBalances(latestTxs) {
  const custSchemeBalanceMap = new Map()
  const custBalanceMap = new Map()
  latestTxs.forEach((row) => {
    const cid = String(row._id.customer_id)
    const sid = String(row._id.scheme_id)
    const bal = num(row.new_balance)
    if (!custSchemeBalanceMap.has(`${cid}_${sid}`)) custSchemeBalanceMap.set(`${cid}_${sid}`, bal)
    if (!custBalanceMap.has(cid)) custBalanceMap.set(cid, bal)
  })
  return { custSchemeBalanceMap, custBalanceMap }
}

// Deposits collected since the start of this month, per customer and scheme.
async function monthCollectionsByScheme(customerIds) {
  const startOfMonth = new Date()
  startOfMonth.setDate(1)
  startOfMonth.setHours(0, 0, 0, 0)

  const monthDepositAgg = await Transaction.aggregate([
    {
      $match: {
        customer_id: { $in: customerIds },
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
  return custSchemeMonthMap
}

// One customer's card on the agent home screen: their enrolled schemes and the primary scheme shown first.
function buildCustomerView(c, { custSchemeGroup, custSchemeBalanceMap, custBalanceMap, custSchemeMonthMap, bankSchemes }) {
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

  // Primary scheme fallback: the bank's first active scheme when the customer has none enrolled.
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
}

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

  const assignedCustomers = await claimUnassignedCustomers(agent, initialAssignedCustomers)

  const held = Math.max(sumBy(windowRows, 'D') - sumBy(windowRows, 'W'), 0)
  const limit = num(agent.cash_holding_limit)
  const oldest = windowRows.reduce((min, row) => Math.min(min, new Date(row.collect_date).getTime()), now)
  const dayNumber = windowRows.length ? Math.min(Math.floor((now - oldest) / DAY_MS) + 1, holdingDays) : 1

  const collected = sumBy(todayRows, 'D')
  const payouts = sumBy(todayRows, 'W')
  const visited = new Set(todayDocs.filter((t) => t.transaction_status !== 'C').map((t) => String(t.customer_id?._id)))

  const customerIds = assignedCustomers.map((c) => c._id)
  const [customerSchemes, latestTxs, custSchemeMonthMap] = await Promise.all([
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
    monthCollectionsByScheme(customerIds),
  ])

  // Group customer schemes by customer_id
  const custSchemeGroup = new Map()
  customerSchemes.forEach((cs) => {
    const cid = String(cs.customer_id)
    if (!custSchemeGroup.has(cid)) custSchemeGroup.set(cid, [])
    custSchemeGroup.get(cid).push(cs)
  })
  const { custSchemeBalanceMap, custBalanceMap } = indexLatestBalances(latestTxs)

  const completedTxItems = todayDocs.map(formatHomeTransaction)
  const lastTransaction = todayDocs.length > 0 ? completedTxItems[0] : formatHomeTransaction(latestOverallTxDoc)
  const customerContext = { custSchemeGroup, custSchemeBalanceMap, custBalanceMap, custSchemeMonthMap, bankSchemes }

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
    customers: assignedCustomers
      .map((c) => buildCustomerView(c, customerContext))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })),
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

const REPLAY_CONFLICT_MSG = 'Client transaction ID was already used for a different transaction.'

// Checks the request fields. Returns the cleaned values, or an error message for the user.
function parseTransactionInput(body) {
  const { customerId, schemeId, amount, type = 'D', mode = 'C', clientTxId } = body ?? {}
  const clientId = typeof clientTxId === 'string' && clientTxId.trim() ? clientTxId.trim() : null
  if (clientId && clientId.length > 100) return { error: 'Invalid client transaction ID.' }
  if (!customerId || !mongoose.isValidObjectId(customerId)) return { error: 'Valid customer ID is required.' }
  if (schemeId && !mongoose.isValidObjectId(schemeId)) return { error: 'Valid scheme ID is required.' }
  if (type !== 'D' && type !== 'W') return { error: 'Transaction type must be D (Deposit) or W (Withdrawal).' }
  if (mode !== 'C' && mode !== 'T') return { error: 'Transaction mode must be C (Cash) or T (Transfer).' }
  const rawAmount = Number(amount)
  const transactAmount = Number.isFinite(rawAmount) ? roundMoney(rawAmount) : NaN
  if (!Number.isFinite(transactAmount) || transactAmount <= 0) return { error: 'Valid positive amount is required.' }
  return { input: { customerId, schemeId, type, mode, clientTxId: clientId, transactAmount } }
}

// A reused client id only counts as a replay when it matches this request's customer, type and amount.
const isSameReplay = (doc, { customerId, type, transactAmount }) =>
  String(doc.customer_id?._id ?? doc.customer_id) === String(customerId) &&
  doc.transact_type === type &&
  num(doc.transact_amt) === transactAmount

// Allows up to 1-day backdating for offline entries. Rejects future dates and dates inside a confirmed handover.
// Returns the time to record (now when none was sent), or an error message.
async function resolveTransactionTime(agent, rawClientTime, now) {
  if (rawClientTime == null || rawClientTime === '') return { txTime: now }
  const parsed = new Date(rawClientTime)
  if (isNaN(parsed.getTime())) return { error: 'Invalid transaction date.' }
  if (parsed.getTime() > now.getTime() + 5 * 60 * 1000) return { error: 'Transaction date cannot be in the future.' }
  if (parsed.getTime() < now.getTime() - DAY_MS) return { error: 'Transactions can only be backdated up to 1 day.' }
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
      return { error: 'Transaction date falls within an already confirmed handover period.' }
    }
  }
  return { txTime: parsed }
}

// Bank approval status. Old records may have no status, so read it the way the bank screens do.
// Returns the message to show when the customer cannot take entries, or null.
function customerBlockMessage(customer) {
  const status = customer.status ?? (customer.is_approved !== false ? 'A' : 'P')
  if (status === 'A') return null
  if (status === 'P' || customer.is_approved === false) {
    return `Customer "${customer.name}" enrollment is pending bank approval. Transactions are enabled once approved by the bank.`
  }
  if (status === 'I') {
    return `Customer "${customer.name}" is currently deactivated. Please contact the branch to reactivate account.`
  }
  if (status === 'R') return `Customer "${customer.name}" enrollment was rejected by the bank.`
  return null
}

// Picks the scheme for this entry: the requested one (active, and enrolled when the customer has enrolments),
// else the customer's first enrolled scheme, else any active scheme of the bank.
async function resolveScheme(agent, schemeId, enrolledCustomerSchemes) {
  if (schemeId) {
    const activeScheme = await Scheme.findOne({ _id: schemeId, bank_id: agent.bank_id, status: 'A' }).lean()
    if (!activeScheme) return { error: 'Selected scheme does not exist or is inactive.' }
    if (enrolledCustomerSchemes.length > 0) {
      const isEnrolled = enrolledCustomerSchemes.some((cs) => String(cs.scheme_id?._id || cs.scheme_id) === String(schemeId))
      if (!isEnrolled) {
        return {
          error: `Customer is not enrolled in scheme '${activeScheme.scheme_name}'. Only customer's enrolled schemes are available for transactions.`,
        }
      }
    }
    return { finalSchemeId: schemeId, activeScheme }
  }
  if (enrolledCustomerSchemes.length > 0 && enrolledCustomerSchemes[0].scheme_id) {
    const activeScheme = enrolledCustomerSchemes[0].scheme_id
    return { finalSchemeId: activeScheme._id, activeScheme }
  }
  const activeScheme = await Scheme.findOne({ bank_id: agent.bank_id, status: 'A' }).lean()
  if (!activeScheme) return { error: 'No active scheme found.' }
  return { finalSchemeId: activeScheme._id, activeScheme }
}

// Runs inside the customer-and-scheme lock and transaction: reads the running balance, checks it, and writes the entry.
async function postLedgerEntry(session, { agent, customerId, finalSchemeId, enrolledCustomerSchemes, type, mode, transactAmount, txTime, clientTxId }) {
  const lastTx = await Transaction.findOne({
    customer_id: customerId,
    scheme_id: finalSchemeId,
    transaction_status: { $ne: 'C' },
  })
    .session(session)
    .sort({ collect_date: -1, _id: -1 })
    .lean()

  // The running balance comes from the newest row, so an entry older than it would be left out of the balance.
  if (lastTx && txTime < lastTx.collect_date) {
    return {
      errorStatus: HTTP_STATUS.BAD_REQUEST,
      errorMessage: 'This entry is earlier than the latest entry for this customer and scheme.',
    }
  }

  const { reset_opening_monthly: resetMonthly } = (await Scheme.findById(finalSchemeId).session(session).select('reset_opening_monthly').lean()) ?? {}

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
    ...(clientTxId && { client_tx_id: clientTxId }),
  }

  // A concurrent request with the same client id may have committed while we waited for the lock.
  if (clientTxId) {
    const replay = await Transaction.findOne({ agent_id: agent._id, client_tx_id: clientTxId }).session(session)
    if (replay) {
      if (!isSameReplay(replay, { customerId, type, transactAmount })) {
        return { errorStatus: HTTP_STATUS.CONFLICT, errorMessage: REPLAY_CONFLICT_MSG }
      }
      return { transaction: replay, openingBal, newBalance, idempotentHit: true }
    }
  }
  const transaction = await Transaction.create({ ...txPayload, receipt_no: makeReceiptNo() }, { session })

  return { transaction, openingBal, newBalance, idempotentHit: false }
}

export async function createAgentTransaction(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub })
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const parsed = parseTransactionInput(req.body)
  if (parsed.error) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: parsed.error })
  const { customerId, schemeId, type, mode, clientTxId, transactAmount } = parsed.input

  const timed = await resolveTransactionTime(agent, req.body?.transactTime ?? req.body?.transactionTime ?? req.body?.time, new Date())
  if (timed.error) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: timed.error })

  // Verify customer belongs to this agent
  const customer = await Customer.findOne({ _id: customerId, agent_id: agent._id })
  if (!customer) {
    return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found or not assigned to you.' })
  }

  if (clientTxId) {
    const existing = await Transaction.findOne({
      agent_id: agent._id,
      client_tx_id: clientTxId,
    })
      .populate('customer_id', 'name shop_name account_no phone address')
      .populate('scheme_id', 'scheme_name scheme_description receipt_config')
      .lean()
    if (existing) {
      if (!isSameReplay(existing, { customerId, type, transactAmount })) {
        return res.status(HTTP_STATUS.CONFLICT).json({ message: REPLAY_CONFLICT_MSG })
      }
      return res.status(HTTP_STATUS.OK).json({
        message: 'Transaction already recorded.',
        idempotent: true,
        transaction: formatAgentTransactionResponse(existing),
      })
    }
  }

  const blocked = customerBlockMessage(customer)
  if (blocked) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: blocked })

  const enrolledCustomerSchemes = await CustomerScheme.find({ customer_id: customerId }).populate('scheme_id').lean()
  const scheme = await resolveScheme(agent, schemeId, enrolledCustomerSchemes)
  if (scheme.error) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: scheme.error })
  const { finalSchemeId, activeScheme } = scheme

  if (type === 'W' && activeScheme && activeScheme.permitted_operation === 'S') {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({
      message: `Withdrawals are not permitted for scheme '${activeScheme.scheme_name}' (Deposit Only).`,
    })
  }

  const result = await withTxLock(`${customerId}_${finalSchemeId}`, (session) => postLedgerEntry(session, {
    agent,
    customerId,
    finalSchemeId,
    enrolledCustomerSchemes,
    type,
    mode,
    transactAmount,
    txTime: timed.txTime,
    clientTxId,
  }))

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
