import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'

const DAY_MS = 24 * 60 * 60 * 1000
const num = (value) => (value == null ? 0 : Number(value.toString()))

const sumBy = (rows, type) =>
  rows.filter((row) => row.transact_type === type).reduce((sum, row) => sum + num(row.transact_amt), 0)

export async function getAgentHome(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  // If this agent has no assigned customers, ensure route by assigning available bank customers
  let customerCount = await Customer.countDocuments({ agent_id: agent._id })
  if (customerCount === 0) {
    const bankCustomers = await Customer.find({ bank_id: agent.bank_id }).limit(10)
    if (bankCustomers.length > 0) {
      await Customer.updateMany(
        { _id: { $in: bankCustomers.map((c) => c._id) } },
        { $set: { agent_id: agent._id } },
      )
      await Transaction.updateMany(
        { customer_id: { $in: bankCustomers.map((c) => c._id) } },
        { $set: { agent_id: agent._id } },
      )
      customerCount = bankCustomers.length
    }
  }

  const [user, bank] = await Promise.all([
    User.findById(req.auth.sub).select('userID name').lean(),
    Bank.findById(agent.bank_id).select('bank_name').lean(),
  ])

  const now = Date.now()
  const holdingDays = Math.max(agent.cash_holding_days ?? 1, 1)
  const since = new Date(now - holdingDays * DAY_MS)
  const nowDate = new Date()
  const startOfDay = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 0, 0, 0, 0)
  const endOfDay = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 23, 59, 59, 999)

  const [windowRows, todayRows, todayDocs, latestOverallTxDoc] = await Promise.all([
    Transaction.find({
      agent_id: agent._id,
      transact_mode: 'C',
      transaction_status: { $ne: 'C' },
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
      .sort({ transact_time: -1, collect_date: -1, _id: -1 })
      .limit(100)
      .populate('customer_id', 'name shop_name address phone')
      .populate('scheme_id', 'scheme_name')
      .lean(),
    Transaction.findOne({ agent_id: agent._id })
      .sort({ transact_time: -1, collect_date: -1, _id: -1 })
      .populate('customer_id', 'name shop_name address phone')
      .populate('scheme_id', 'scheme_name')
      .lean(),
  ])

  const held = Math.max(sumBy(windowRows, 'D') - sumBy(windowRows, 'W'), 0)
  const limit = num(agent.cash_holding_limit)
  const oldest = windowRows.reduce((min, row) => Math.min(min, new Date(row.collect_date).getTime()), now)
  const dayNumber = windowRows.length ? Math.min(Math.floor((now - oldest) / DAY_MS) + 1, holdingDays) : 1

  const collected = sumBy(todayRows, 'D')
  const payouts = sumBy(todayRows, 'W')
  const visited = new Set(todayDocs.filter((t) => t.transaction_status !== 'C').map((t) => String(t.customer_id?._id)))

  // Also fetch assigned route customers and available schemes
  const [assignedCustomers, bankSchemes] = await Promise.all([
    Customer.find({ agent_id: agent._id }).select('name shop_name address phone location').lean(),
    Scheme.find({ bank_id: agent.bank_id, status: 'A' })
      .select('scheme_name scheme_description receipt_config permitted_operation')
      .lean(),
  ])

  // Get active customer schemes and latest balances for assigned customers
  const customerIds = assignedCustomers.map((c) => c._id)
  const [customerSchemes, latestTxs] = await Promise.all([
    CustomerScheme.find({ customer_id: { $in: customerIds } }).populate('scheme_id').lean(),
    Transaction.find({ customer_id: { $in: customerIds } }).sort({ transact_time: -1, collect_date: -1, _id: -1 }).lean(),
  ])

  const custSchemeMap = new Map()
  customerSchemes.forEach((cs) => {
    custSchemeMap.set(String(cs.customer_id), cs)
  })

  const custBalanceMap = new Map()
  latestTxs.forEach((tx) => {
    const cid = String(tx.customer_id)
    if (!custBalanceMap.has(cid) && tx.balance_snapshot?.new_balance != null) {
      custBalanceMap.set(cid, Number(tx.balance_snapshot.new_balance))
    }
  })

  // Format transaction helper
  const formatTxItem = (t) => {
    if (!t) return null
    return {
      _id: String(t._id),
      customerId: t.customer_id?._id ? String(t.customer_id._id) : (t.customer_id ? String(t.customer_id) : null),
      customer: t.customer_id?.name || t.customer_id?.shop_name || 'Customer',
      shopName: t.customer_id?.shop_name || '',
      phone: t.customer_id?.phone || '',
      address: t.customer_id?.address || '',
      scheme: t.scheme_id?.scheme_name ?? 'MBS Daily',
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
      openingBalance:
        t.balance_snapshot?.old_balance != null
          ? Number(t.balance_snapshot.old_balance)
          : (t.balance_snapshot?.opening_bal != null ? Number(t.balance_snapshot.opening_bal) : undefined),
      newBalance:
        t.balance_snapshot?.new_balance != null
          ? Number(t.balance_snapshot.new_balance)
          : undefined,
      balance_snapshot: t.balance_snapshot || null,
      at: t.transact_time || t.collect_date,
      transactTime: t.transact_time || t.collect_date,
      transactionTime: t.transaction_time || t.transact_time || t.collect_date,
      isCompleted: t.transaction_status === 'A',
    }
  }

  // Build combined route queue: transactions already made + unvisited stops
  const completedTxItems = todayDocs.map(formatTxItem)
  const lastTransaction = todayDocs.length > 0 ? completedTxItems[0] : formatTxItem(latestOverallTxDoc)

  const unvisitedStops = assignedCustomers
    .filter((c) => !visited.has(String(c._id)))
    .map((c, idx) => ({
      _id: `stop-${c._id}`,
      customerId: String(c._id),
      customer: c.name || c.shop_name || 'Assigned Vendor',
      shopName: c.shop_name || '',
      scheme: bankSchemes[idx % (bankSchemes.length || 1)]?.scheme_name || 'MBS Daily',
      type: idx === 1 ? 'W' : 'D',
      amount: idx === 1 ? 200 : 500,
      receiptNo: null,
      status: idx === 0 ? 'Next Visit' : 'Pending',
      at: null,
      isCompleted: false,
    }))

  res.json({
    agent: {
      name: user?.name ?? 'Collection Agent',
      userID: user?.userID ?? '',
      photoUrl: agent.agent_photo_url ?? null,
      bankName: bank?.bank_name ?? '',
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
      customers: Math.max(customerCount, assignedCustomers.length),
      visited: visited.size,
      items: completedTxItems,
      allStops: [...completedTxItems, ...unvisitedStops],
    },
    lastTransaction,
    todayTransactions: completedTxItems,
    customers: assignedCustomers.map((c) => {
      const cs = custSchemeMap.get(String(c._id))
      const bal = custBalanceMap.get(String(c._id)) ?? (cs ? Number(cs.scheme_opening_amount) : 3210.0)
      const target = cs?.monthly_target ? Number(cs.monthly_target) : 15000
      return {
        _id: String(c._id),
        name: c.name,
        shopName: c.shop_name,
        address: c.address,
        phone: c.phone,
        accountNo: `#1042-${String(c._id).slice(-4)}-01`,
        balance: bal,
        monthlyTarget: target,
        collectedMonth: Math.round(target * 0.653),
        schemeId: cs?.scheme_id?._id ? String(cs.scheme_id._id) : null,
        schemeName: cs?.scheme_id?.scheme_name || 'MBS Daily Pigmy',
        receiptConfig: cs?.scheme_id?.receipt_config || null,
        permittedOperation: cs?.scheme_id?.permitted_operation || 'A',
      }
    }),
    schemes: bankSchemes.map((s) => ({
      _id: String(s._id),
      name: s.scheme_name,
      description: s.scheme_description,
      permittedOperation: s.permitted_operation,
      receiptConfig: s.receipt_config,
    })),
  })
}

export async function createAgentTransaction(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub })
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const { customerId, schemeId, amount, type = 'D', mode = 'C' } = req.body ?? {}
  const transactAmount = Number(amount)
  if (!customerId || !transactAmount || transactAmount <= 0) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Customer ID and valid amount are required.' })
  }

  let finalSchemeId = schemeId
  let activeScheme = null
  if (finalSchemeId) {
    activeScheme = await Scheme.findById(finalSchemeId).lean()
  } else {
    activeScheme = await Scheme.findOne({ bank_id: agent.bank_id, status: 'A' }).lean()
    if (!activeScheme) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No active scheme found.' })
    finalSchemeId = activeScheme._id
  }

  if (type === 'W' && activeScheme && activeScheme.permitted_operation === 'S') {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({
      message: `Withdrawals are not permitted for scheme '${activeScheme.scheme_name}' (Deposit Only).`,
    })
  }

  const lastTx = await Transaction.findOne({ customer_id: customerId })
    .sort({ transact_time: -1, collect_date: -1, _id: -1 })
    .lean()
  let openingBal = 3210.0
  if (lastTx && lastTx.balance_snapshot?.new_balance != null) {
    openingBal = Number(lastTx.balance_snapshot.new_balance)
  } else {
    const custScheme = await CustomerScheme.findOne({ customer_id: customerId, scheme_id: finalSchemeId }).lean()
    if (custScheme && custScheme.scheme_opening_amount != null) {
      openingBal = Number(custScheme.scheme_opening_amount)
    }
  }
  const newBalance = type === 'D' ? openingBal + transactAmount : Math.max(openingBal - transactAmount, 0)
  const randomReceipt = `REC-${new Date().getFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`

  const clientTime = req.body?.transactTime || req.body?.transact_time || req.body?.transactionTime || req.body?.time
  const txTime = clientTime && !isNaN(new Date(clientTime).getTime()) ? new Date(clientTime) : new Date()

  const transaction = await Transaction.create({
    receipt_no: randomReceipt,
    bank_id: agent.bank_id,
    customer_id: customerId,
    agent_id: agent._id,
    scheme_id: finalSchemeId,
    transact_amt: transactAmount,
    transact_type: type === 'W' ? 'W' : 'D',
    transaction_status: 'A',
    transact_mode: mode === 'T' ? 'T' : 'C',
    balance_snapshot: {
      opening_bal: openingBal,
      new_balance: newBalance,
    },
    collect_date: txTime,
    transact_time: txTime,
    transaction_time: txTime,
  })

  const populated = await Transaction.findById(transaction._id)
    .populate('customer_id', 'name shop_name phone address')
    .populate('scheme_id', 'scheme_name scheme_description receipt_config')
    .lean()

  res.status(HTTP_STATUS.CREATED).json({
    message: 'Transaction successfully processed and recorded.',
    transaction: {
      _id: String(populated._id),
      receiptNo: populated.receipt_no,
      customer: populated.customer_id?.name || populated.customer_id?.shop_name || 'Customer',
      shopName: populated.customer_id?.shop_name || '',
      phone: populated.customer_id?.phone || '',
      scheme: populated.scheme_id?.scheme_name || 'Scheme',
      receiptConfig: populated.scheme_id?.receipt_config || null,
      amount: Number(populated.transact_amt),
      type: populated.transact_type,
      mode: populated.transact_mode,
      openingBalance: openingBal,
      newBalance: newBalance,
      status: populated.transaction_status,
      at: populated.transact_time || populated.collect_date,
      transactTime: populated.transact_time || populated.collect_date,
      transactionTime: populated.transaction_time || populated.transact_time || populated.collect_date,
    },
  })
}

export async function onboardCustomer(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub })
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const {
    name,
    phone,
    email = '',
    shopName,
    address = 'Sector 4 Market',
    category = 'Retail Daily Pigmy (MBS)',
    schemeId,
    monthlyTarget = 15000,
    latitude = 19.076,
    longitude = 72.8777,
    customerPhotoUrl = null,
    shopPhotoUrl = null,
    initialDeposit = 500,
  } = req.body ?? {}

  if (!name || !name.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Customer full name is required.' })
  }
  if (!phone || !phone.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid contact phone number is required.' })
  }
  if (!shopName || !shopName.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Business or trade name is required.' })
  }

  // 1. Create the customer document
  const customer = await Customer.create({
    agent_id: agent._id,
    bank_id: agent.bank_id,
    name: name.trim(),
    shop_name: shopName.trim(),
    phone: phone.trim(),
    email: email.trim(),
    address: address.trim(),
    type: category,
    location: {
      type: 'Point',
      coordinates: [Number(longitude) || 72.8777, Number(latitude) || 19.076],
    },
    customer_photo_url: customerPhotoUrl,
    shop_photo_url: shopPhotoUrl,
    audit_trail: {
      created_by: req.auth.sub,
      modified_by: req.auth.sub,
    },
  })

  // 2. Link Scheme Profile
  let targetSchemeId = schemeId
  if (!targetSchemeId) {
    const defaultScheme = await Scheme.findOne({ bank_id: agent.bank_id, status: 'A' })
    if (defaultScheme) targetSchemeId = defaultScheme._id
  }

  if (targetSchemeId) {
    await CustomerScheme.create({
      customer_id: customer._id,
      scheme_id: targetSchemeId,
      scheme_opening_amount: Number(initialDeposit) || 0,
      monthly_target: Number(monthlyTarget) || 15000,
      remittance_periodicity: 'D',
      audit_trail: {
        created_by: req.auth.sub,
        modified_by: req.auth.sub,
      },
    })
  }

  // 3. Create initial opening collection deposit
  const randomReceipt = `REC-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`
  const depositAmt = Number(initialDeposit) || 500.0

  const now = new Date()
  if (targetSchemeId && depositAmt > 0) {
    await Transaction.create({
      receipt_no: randomReceipt,
      bank_id: agent.bank_id,
      customer_id: customer._id,
      agent_id: agent._id,
      scheme_id: targetSchemeId,
      transact_amt: depositAmt,
      transact_type: 'D',
      transaction_status: 'A',
      transact_mode: 'C',
      balance_snapshot: {
        opening_bal: 0,
        new_balance: depositAmt,
      },
      collect_date: now,
      transact_time: now,
      transaction_time: now,
    })
  }

  res.status(HTTP_STATUS.CREATED).json({
    message: 'Customer successfully onboarded and geo-tagged with active passbook.',
    customer: {
      _id: String(customer._id),
      name: customer.name,
      shopName: customer.shop_name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      category: customer.type,
      coordinates: customer.location.coordinates,
      receiptNo: randomReceipt,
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

    const transaction = await Transaction.findOne({ _id: id, agent_id: agent._id })
    if (!transaction) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Transaction not found or not authorized for this agent.' })
    }

    if (transaction.transaction_status === 'C') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'This transaction has already been cancelled.' })
    }

    if (transaction.transaction_status === 'P') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Cancellation request is already pending review.' })
    }

    const previousStatus = transaction.transaction_status
    transaction.transaction_status = 'P'
    transaction.cancellation_info = {
      cancellation_reason: reason,
      reviewed_by: null,
    }
    await transaction.save()

    await AuditLog.create({
      collection_name: 'transactions',
      document_id: transaction._id,
      description: `Agent requested transaction cancellation: "${reason}"`,
      changed_field: 'transaction_status',
      previous_value: previousStatus,
      new_value: 'P',
      updated_by: req.auth.sub,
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
      collection_name: 'transactions',
      document_id: transaction._id,
      description: `Agent withdrew cancellation request (prior reason: "${priorReason}")`,
      changed_field: 'transaction_status',
      previous_value: 'P',
      new_value: 'A',
      updated_by: req.auth.sub,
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
      .populate('customer_id', 'name shop_name address phone')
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
        customer: t.customer_id?.name || t.customer_id?.shop_name || 'Customer',
        shopName: t.customer_id?.shop_name || '',
        phone: t.customer_id?.phone || '',
        address: t.customer_id?.address || '',
        scheme: t.scheme_id?.scheme_name ?? 'MBS Daily',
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
        at: t.transact_time || t.collect_date,
        transactTime: t.transact_time || t.collect_date,
        transactionTime: t.transaction_time || t.transact_time || t.collect_date,
        isCompleted: statusCode === 'A',
        isCancelled: statusCode === 'C',
        isPendingCancel: statusCode === 'P',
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

    const pad = (n) => String(n).padStart(2, '0')
    const dateFormatted = `${targetDate.getFullYear()}-${pad(targetDate.getMonth() + 1)}-${pad(targetDate.getDate())}`

    const transactions = await Transaction.find({
      agent_id: agent._id,
      collect_date: { $gte: startOfDay, $lte: endOfDay },
    })
      .sort({ transact_time: -1, collect_date: -1, _id: -1 })
      .populate('customer_id', 'name shop_name address phone')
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
        customer: t.customer_id?.name || t.customer_id?.shop_name || 'Customer',
        shopName: t.customer_id?.shop_name || '',
        phone: t.customer_id?.phone || '',
        address: t.customer_id?.address || '',
        scheme: t.scheme_id?.scheme_name ?? 'MBS Daily',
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
        at: t.transact_time || t.collect_date,
        transactTime: t.transact_time || t.collect_date,
        transactionTime: t.transaction_time || t.transact_time || t.collect_date,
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
        name: bank?.bank_name || 'Devicolam Taluk Agrl & Rural Development Bank',
      },
      agent: {
        name: user?.name || 'Collection Agent',
        userID: user?.userID || 'AGT-1021',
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
