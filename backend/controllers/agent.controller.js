import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Route } from '../models/Route.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { toLatLng } from '../utils/geo.js'
import { getPhotoUrl } from '../utils/s3.js'
import { DAY_MS, canUsePortal, effectiveStatus, num, sumBy } from './bank.common.js'
import { toRouteView } from './agent.route.controller.js'
import { istDayBounds, istDayKey, istDayStart } from '../utils/istDay.js'
import { zeroPastCycles } from '../utils/schemeOpening.js'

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
  const startOfMonth = istDayStart(`${istDayKey(new Date()).slice(0, 7)}-01`)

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
        // Lets the phone's saved copy zero this balance when a new month starts.
        ...(cs.scheme_id.reset_opening_monthly && custSchemeBalanceMap.has(`${cid}_${sId}`) && { resetsMonthly: true }),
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
    // Receipts carry the statement link only when this customer can sign in.
    portalAccess: canUsePortal(c),
    balance: bal,
    monthlyTarget: target,
    collectedMonth: collectedMo,
    targetPct,
    schemeId: primaryScheme?.schemeId || null,
    schemeName: primaryScheme?.schemeName || null,
    receiptConfig: primaryScheme?.receiptConfig || null,
    permittedOperation: primaryScheme?.permittedOperation || 'A',
    enrolledSchemes: enrolledSchemes.length > 0 ? enrolledSchemes : (primaryScheme ? [primaryScheme] : []),
    status: effectiveStatus(c),
    approvalStatus: c.pending_update != null ? 'PENDING_UPDATE' : (c.approval_status || 'APPROVED'),
    isApproved: effectiveStatus(c) === 'A',
  }
}

export async function getAgentHome(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const now = Date.now()
  const holdingDays = Math.max(agent.cash_holding_days ?? 1, 1)
  const { start: startOfDay, end: endOfDay } = istDayBounds(now)

  const [
    user,
    bank,
    windowAgg,
    todayRows,
    todayDocs,
    latestOverallTxDoc,
    assignedCustomers,
    bankSchemes,
    agentRoutes,
  ] = await Promise.all([
    User.findById(req.auth.sub).select('userID name').lean(),
    Bank.findById(agent.bank_id).select('bank_name phone').lean(),
    Transaction.aggregate([
      {
        $match: {
          agent_id: agent._id,
          transact_mode: 'C',
          transaction_status: { $ne: 'C' },
          handover_status: { $ne: 'handed_over' },
        },
      },
      {
        $group: {
          _id: null,
          deposits: { $sum: { $cond: [{ $eq: ['$transact_type', 'D'] }, '$transact_amt', 0] } },
          withdrawals: { $sum: { $cond: [{ $eq: ['$transact_type', 'W'] }, '$transact_amt', 0] } },
          count: { $sum: 1 },
          oldest: { $min: '$collect_date' },
        },
      },
    ]),
    Transaction.find({
      agent_id: agent._id,
      transaction_status: { $ne: 'C' },
      collect_date: { $gte: startOfDay, $lte: endOfDay },
    })
      .select('transact_type transact_amt')
      .lean(),
    // All of today's entries: the phone works out from them who is still to be visited.
    Transaction.find({ agent_id: agent._id, collect_date: { $gte: startOfDay, $lte: endOfDay } })
      .sort({ collect_date: -1, _id: -1 })
      .populate('customer_id', 'name shop_name account_no address phone location')
      .populate('scheme_id', 'scheme_name')
      .lean(),
    Transaction.findOne({ agent_id: agent._id })
      .sort({ collect_date: -1, _id: -1 })
      .populate('customer_id', 'name shop_name account_no address phone location')
      .populate('scheme_id', 'scheme_name')
      .lean(),
    Customer.find({ agent_id: agent._id })
      .select('name shop_name account_no address phone email email_verified location status is_approved approval_status pending_update')
      .sort({ name: 1 })
      .lean(),
    Scheme.find({ bank_id: agent.bank_id, status: 'A' })
      .select('scheme_name scheme_description receipt_config permitted_operation default_monthly_target')
      .lean(),
    Route.find({ agent_id: agent._id }).sort({ createdAt: 1 }).lean(),
  ])


  const windowTotals = windowAgg[0] ?? { deposits: 0, withdrawals: 0, count: 0, oldest: null }
  const held = Math.max(num(windowTotals.deposits) - num(windowTotals.withdrawals), 0)
  const limit = num(agent.cash_holding_limit)
  const oldest = windowTotals.oldest ? Math.min(new Date(windowTotals.oldest).getTime(), now) : now
  const dayNumber = windowTotals.count ? Math.floor((now - oldest) / DAY_MS) + 1 : 1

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
          { $sort: { customer_id: 1, scheme_id: 1, collect_date: -1, _id: -1 } },
          {
            $group: {
              _id: { customer_id: '$customer_id', scheme_id: '$scheme_id' },
              new_balance: { $first: '$balance_snapshot.new_balance' },
              last_date: { $first: '$collect_date' },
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
  const { custSchemeBalanceMap, custBalanceMap } = indexLatestBalances(await zeroPastCycles(latestTxs, 'new_balance'))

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
      bankPhone: bank?.phone ?? '',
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
