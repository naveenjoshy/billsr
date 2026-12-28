import mongoose from 'mongoose'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { User } from '../models/User.js'
import { Customer } from '../models/Customer.js'
import { Transaction } from '../models/Transaction.js'
import { Scheme } from '../models/Scheme.js'
import { escapeRegex } from '../utils/regex.js'
import { money } from './bank.common.js'
import { istDayBounds, istDayKey, istTimeLabel } from '../utils/istDay.js'

// Builds the two database queries for the audit log page: one for audit rows, one for transactions.
async function buildAuditQueries({ bankId, agentId, customerId, startDate, endDate, type, search }) {
  // 1. Date range filter
  const dateQuery = {}
  if (startDate) {
    dateQuery.$gte = istDayBounds(startDate).start
  }
  if (endDate) {
    dateQuery.$lte = istDayBounds(endDate).end
  }

  // 2. Resolve target scope
  const isValidId = (id) => id && mongoose.isValidObjectId(id)

  let targetBankObj = null
  let targetAgentObj = null
  let targetCustomerObj = null

  if (isValidId(bankId)) {
    targetBankObj = await Bank.findById(bankId).lean()
  }
  if (isValidId(agentId)) {
    targetAgentObj = await Agent.findById(agentId).populate('user_id', 'name userID').lean()
  }
  if (isValidId(customerId)) {
    targetCustomerObj = await Customer.findById(customerId).lean()
  }

  // 3. Collect Document IDs for AuditLog $or matching
  let agentIds = []
  let customerIds = []
  let txIds = []
  let schemeIds = []

  if (targetCustomerObj) {
    customerIds = [targetCustomerObj._id]
    const txs = await Transaction.find({ customer_id: targetCustomerObj._id }).select('_id').lean()
    txIds = txs.map((t) => t._id)
  } else if (targetAgentObj) {
    agentIds = [targetAgentObj._id]
    // shortcut: loads every receipt id of the agent into memory and one $in query; a few tens of thousands is fine, past that match audit rows by bank and time window instead.
    const [custs, txs] = await Promise.all([
      Customer.find({ agent_id: targetAgentObj._id }).select('_id').lean(),
      Transaction.find({ agent_id: targetAgentObj._id }).select('_id').lean(),
    ])
    customerIds = custs.map((c) => c._id)
    txIds = txs.map((t) => t._id)
  } else if (targetBankObj) {
    // Transactions are matched by bank_id below, so their ids are not collected here.
    const [agents, custs, schemes] = await Promise.all([
      Agent.find({ bank_id: targetBankObj._id }).select('_id').lean(),
      Customer.find({ bank_id: targetBankObj._id }).select('_id').lean(),
      Scheme.find({ bank_id: targetBankObj._id }).select('_id').lean(),
    ])
    agentIds = agents.map((a) => a._id)
    customerIds = custs.map((c) => c._id)
    schemeIds = schemes.map((s) => s._id)
  }

  // 4. Search and type filters run in the database, so they see every matching row, not only the newest ones.
  let searchAudit = null
  let searchTx = null
  if (search && search.trim()) {
    const searchRx = new RegExp(escapeRegex(search.trim()), 'i')
    const [banks, users] = await Promise.all([
      Bank.find({ bank_name: searchRx }).select('_id').lean(),
      User.find({ $or: [{ name: searchRx }, { userID: searchRx }] }).select('_id').lean(),
    ])
    const bankIds = banks.map((b) => b._id)
    const userIds = users.map((u) => u._id)
    // shortcut: a search matches at most 500 agents and 500 customers; a broader search shows the first 500 matches.
    const matchAgentIds = (await Agent.find({ $or: [{ bank_id: { $in: bankIds } }, { user_id: { $in: userIds } }] }).limit(500).select('_id').lean()).map((a) => a._id)
    const matchCustomerIds = (await Customer.find({
      $or: [{ name: searchRx }, { shop_name: searchRx }, { bank_id: { $in: bankIds } }, { agent_id: { $in: matchAgentIds } }],
    }).limit(500).select('_id').lean()).map((c) => c._id)
    searchAudit = {
      $or: [
        { description: searchRx },
        { collection_name: 'banks', document_id: { $in: bankIds } },
        { collection_name: 'agents', document_id: { $in: matchAgentIds } },
        { collection_name: 'customers', document_id: { $in: matchCustomerIds } },
        { updated_by: { $in: userIds } },
      ],
    }
    searchTx = {
      $or: [
        { receipt_no: searchRx },
        { bank_id: { $in: bankIds } },
        { agent_id: { $in: matchAgentIds } },
        { customer_id: { $in: matchCustomerIds } },
        { 'cancellation_info.reviewed_by': { $in: userIds } },
      ],
    }
  }

  // Event type comes from keywords in the description (audit rows) or from status (transactions).
  // Same order as the rest of this handler: warning, then danger, then settlement, then info.
  const WARN = /breach|warn|exceeded|cancellation/i
  const DANGER = /suspend|lock|drop|delete/i
  const SETTLE = /settle|deposit|payout/i
  const AUDIT_TYPE = {
    warning: { description: WARN },
    danger: { $and: [{ description: { $not: WARN } }, { description: DANGER }] },
    settlement: { $and: [{ description: { $not: WARN } }, { description: { $not: DANGER } }, { description: SETTLE }] },
    info: { $and: [{ description: { $not: WARN } }, { description: { $not: DANGER } }, { description: { $not: SETTLE } }] },
  }
  const TX_TYPE = {
    danger: { transaction_status: 'C' },
    warning: { transaction_status: 'P' },
    transaction: { transaction_status: { $nin: ['C', 'P'] } },
  }
  const typeFilter = type && type !== 'all' ? type : null

  // 5. Construct AuditLog query
  const auditAnd = []
  if (Object.keys(dateQuery).length > 0) {
    auditAnd.push({ updated_date: dateQuery })
  }
  if (targetCustomerObj) {
    auditAnd.push({
      $or: [
        { collection_name: 'customers', document_id: targetCustomerObj._id },
        { collection_name: 'transactions', document_id: { $in: txIds } },
      ],
    })
  } else if (targetAgentObj) {
    auditAnd.push({
      $or: [
        { collection_name: 'agents', document_id: targetAgentObj._id },
        { collection_name: 'customers', document_id: { $in: customerIds } },
        { collection_name: 'transactions', document_id: { $in: txIds } },
        ...(targetAgentObj.user_id?._id ? [{ updated_by: targetAgentObj.user_id._id }] : []),
      ],
    })
  } else if (targetBankObj) {
    auditAnd.push({
      $or: [
        { collection_name: 'banks', document_id: targetBankObj._id },
        { collection_name: 'agents', document_id: { $in: agentIds } },
        { collection_name: 'customers', document_id: { $in: customerIds } },
        { collection_name: 'schemes', document_id: { $in: schemeIds } },
        { collection_name: 'transactions', bank_id: targetBankObj._id },
        ...(targetBankObj.user_id ? [{ updated_by: targetBankObj.user_id }] : []),
      ],
    })
  }
  if (searchAudit) auditAnd.push(searchAudit)
  if (typeFilter) auditAnd.push(AUDIT_TYPE[typeFilter] ?? { _id: null })
  const auditQuery = auditAnd.length > 0 ? { $and: auditAnd } : {}

  // 6. Construct Transaction query
  const txAnd = []
  if (Object.keys(dateQuery).length > 0) {
    txAnd.push({ collect_date: dateQuery })
  }
  if (targetCustomerObj) {
    txAnd.push({ customer_id: targetCustomerObj._id })
  } else if (targetAgentObj) {
    txAnd.push({ agent_id: targetAgentObj._id })
  } else if (targetBankObj) {
    txAnd.push({ bank_id: targetBankObj._id })
  }
  if (searchTx) txAnd.push(searchTx)
  if (typeFilter) txAnd.push(TX_TYPE[typeFilter] ?? { _id: null })
  const txQuery = txAnd.length > 0 ? { $and: txAnd } : {}
  return { auditQuery, txQuery }
}

// Turns audit rows into readable rows, looking up the bank, agent and customer names they point to.
async function formatAuditEvents(rawLogs) {
  // Load only the banks, agents and customers these rows point to, not every record.
  const idsFor = (collection) => rawLogs.filter((l) => l.collection_name === collection).map((l) => l.document_id)
  const userIds = [...new Set(rawLogs.map((l) => l.updated_by?._id).filter(Boolean).map(String))]
  const allCustomers = await Customer.find({ _id: { $in: idsFor('customers') } }).select('_id bank_id agent_id name shop_name phone').lean()
  const [allAgents, allBanks] = await Promise.all([
    Agent.find({ $or: [{ _id: { $in: [...idsFor('agents'), ...allCustomers.map((c) => c.agent_id)] } }, { user_id: { $in: userIds } }] })
      .select('_id bank_id user_id phone_no')
      .populate('user_id', 'name userID')
      .lean(),
    Bank.find({ $or: [{ _id: { $in: [...idsFor('banks'), ...allCustomers.map((c) => c.bank_id)] } }, { user_id: { $in: userIds } }] })
      .select('_id bank_name user_id')
      .lean(),
  ])
  // An agent's bank is needed for the bank name on its rows, even when that bank was not referenced directly.
  const knownBankIds = new Set(allBanks.map((b) => String(b._id)))
  const missingBankIds = [...new Set(allAgents.map((a) => String(a.bank_id)))].filter((id) => !knownBankIds.has(id))
  if (missingBankIds.length) {
    allBanks.push(...(await Bank.find({ _id: { $in: missingBankIds } }).select('_id bank_name user_id').lean()))
  }

  // Fast lookups
  const bankMap = new Map(allBanks.map((b) => [String(b._id), b]))
  const agentMap = new Map(allAgents.map((a) => [String(a._id), a]))
  const customerMap = new Map(allCustomers.map((c) => [String(c._id), c]))
  const userToAgentMap = new Map(
    allAgents.filter((a) => a.user_id).map((a) => [String(a.user_id._id || a.user_id), a])
  )
  const userToBankMap = new Map(
    allBanks.filter((b) => b.user_id).map((b) => [String(b.user_id), b])
  )

  // Format AuditLog records
  const auditEvents = rawLogs.map((log) => {
    let bName = 'Global / Core'
    let aName = '—'
    let cName = '—'
    const scopeTag = (log.collection_name || 'SYSTEM').toUpperCase()

    const docIdStr = String(log.document_id)
    if (log.collection_name === 'banks') {
      const b = bankMap.get(docIdStr)
      if (b) bName = b.bank_name
    } else if (log.collection_name === 'agents') {
      const ag = agentMap.get(docIdStr)
      if (ag) {
        aName = `${ag.user_id?.name || 'Agent'} (${ag.user_id?.userID || 'AGT'})`
        const b = bankMap.get(String(ag.bank_id))
        if (b) bName = b.bank_name
      }
    } else if (log.collection_name === 'customers') {
      const cust = customerMap.get(docIdStr)
      if (cust) {
        cName = cust.name + (cust.shop_name ? ` (${cust.shop_name})` : '')
        const ag = agentMap.get(String(cust.agent_id))
        if (ag) aName = `${ag.user_id?.name || 'Agent'} (${ag.user_id?.userID || 'AGT'})`
        const b = bankMap.get(String(cust.bank_id))
        if (b) bName = b.bank_name
      }
    }

    if (bName === 'Global / Core' && log.updated_by?._id) {
      const userStr = String(log.updated_by._id)
      if (userToBankMap.has(userStr)) {
        bName = userToBankMap.get(userStr).bank_name
      } else if (userToAgentMap.has(userStr)) {
        const ag = userToAgentMap.get(userStr)
        aName = `${ag.user_id?.name || log.updated_by.name} (${ag.user_id?.userID || log.updated_by.userID})`
        const b = bankMap.get(String(ag.bank_id))
        if (b) bName = b.bank_name
      }
    }

    const descLower = (log.description || '').toLowerCase()
    let eventType = 'info'
    if (
      descLower.includes('breach') ||
      descLower.includes('warn') ||
      descLower.includes('exceeded') ||
      descLower.includes('cancellation')
    ) {
      eventType = 'warning'
    } else if (
      descLower.includes('suspend') ||
      descLower.includes('lock') ||
      descLower.includes('drop') ||
      descLower.includes('delete')
    ) {
      eventType = 'danger'
    } else if (
      descLower.includes('settle') ||
      descLower.includes('deposit') ||
      descLower.includes('payout')
    ) {
      eventType = 'settlement'
    }

    return {
      id: `aud-${log._id}`,
      description: log.description || `Field ${log.changed_field || 'record'} modified in ${log.collection_name}`,
      timestamp: log.updated_date ? new Date(log.updated_date).toISOString() : new Date().toISOString(),
      date: istDayKey(log.updated_date || new Date()),
      time: log.updated_date ? istTimeLabel(log.updated_date) : '',
      source:
        log.collection_name === 'transactions'
          ? 'Transaction Core'
          : log.collection_name === 'customers'
            ? 'Route Manager'
            : log.collection_name === 'banks'
              ? 'License Authority'
              : 'Security Watchdog',
      type: eventType,
      user: log.updated_by?.name
        ? `${log.updated_by.name} (${log.updated_by.userID || log.updated_by.role})`
        : 'System Core',
      bankName: bName,
      agentName: aName,
      customerName: cName,
      scope: scopeTag,
      changedField: log.changed_field,
      previousValue: log.previous_value,
      newValue: log.new_value,
    }
  })
  return auditEvents
}

// Turns ledger transactions into readable rows.
function formatTransactionEvents(rawTransactions) {
  // Format transaction events
  const txEvents = rawTransactions.map((tx) => {
    const bName = tx.bank_id?.bank_name || 'Bank'
    const aName = tx.agent_id?.user_id?.name
      ? `${tx.agent_id.user_id.name} (${tx.agent_id.user_id.userID})`
      : 'Agent'
    const cName = tx.customer_id?.name
      ? `${tx.customer_id.name}${tx.customer_id.shop_name ? ` (${tx.customer_id.shop_name})` : ''}`
      : 'Customer'

    const isCancelled = tx.transaction_status === 'C'
    const isPendingCancel = tx.transaction_status === 'P'
    const amtStr = money(tx.transact_amt)
    const typeStr = tx.transact_type === 'D' ? 'Deposit' : 'Payout'

    let desc = `CBS Ledger Entry: ${typeStr} of ${amtStr} recorded for receipt #${tx.receipt_no}`
    let eventType = 'transaction'
    if (isCancelled) {
      desc = `Transaction CANCELLED: Receipt #${tx.receipt_no} (${amtStr}). Reason: ${tx.cancellation_info?.cancellation_reason || 'Approved cancellation'}`
      eventType = 'danger'
    } else if (isPendingCancel) {
      desc = `Cancellation PENDING REVIEW: Receipt #${tx.receipt_no} (${amtStr}). Reason: ${tx.cancellation_info?.cancellation_reason || 'Pending verification'}`
      eventType = 'warning'
    }

    const txTimeVal = tx.collect_date
    return {
      id: `tx-${tx._id}`,
      description: desc,
      timestamp: txTimeVal ? new Date(txTimeVal).toISOString() : new Date().toISOString(),
      date: istDayKey(txTimeVal || new Date()),
      time: txTimeVal ? istTimeLabel(txTimeVal) : '',
      source: 'CBS Transaction Ledger',
      type: eventType,
      user: tx.cancellation_info?.reviewed_by?.name || tx.agent_id?.user_id?.name || 'Agent',
      bankName: bName,
      agentName: aName,
      customerName: cName,
      scope: 'TRANSACTION',
      receiptNo: tx.receipt_no,
    }
  })
  return txEvents
}

const PAGE_SIZE = 50

export async function getGlobalAuditLogs(req, res) {
  try {
    const { bankId, agentId, customerId, startDate, endDate, type, search } = req.query
    const page = Math.max(1, Math.floor(Number(req.query.page)) || 1)
    const { auditQuery, txQuery } = await buildAuditQueries({ bankId, agentId, customerId, startDate, endDate, type, search })

    // shortcut: each page reads page x 50 rows from each source so the two can be merged in time order; deep pages read more. Switch to a time cursor if people page past about 50.
    const fetchLimit = page * PAGE_SIZE
    const [rawLogs, rawTransactions, totalAudit, totalTx] = await Promise.all([
      AuditLog.find(auditQuery)
        .sort({ updated_date: -1 })
        .limit(fetchLimit)
        .populate('updated_by', 'name userID role')
        .lean(),
      Transaction.find(txQuery)
        .sort({ collect_date: -1, _id: -1 })
        .limit(fetchLimit)
        .populate('bank_id', 'bank_name')
        .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'userID name' } })
        .populate('customer_id', 'name shop_name phone')
        .populate('scheme_id', 'name')
        .populate('cancellation_info.reviewed_by', 'name userID')
        .lean(),
      AuditLog.countDocuments(auditQuery),
      Transaction.countDocuments(txQuery),
    ])

    const auditEvents = await formatAuditEvents(rawLogs)
    const txEvents = formatTransactionEvents(rawTransactions)

    const combinedEvents = [...auditEvents, ...txEvents].sort(
      (a, b) => new Date(b.timestamp) - new Date(a.timestamp)
    )
    const totalCount = totalAudit + totalTx

    res.json({
      events: combinedEvents.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
      totalCount,
      page,
      pageSize: PAGE_SIZE,
      totalPages: Math.max(1, Math.ceil(totalCount / PAGE_SIZE)),
      filtersApplied: {
        bankId: bankId || null,
        agentId: agentId || null,
        customerId: customerId || null,
        startDate: startDate || null,
        endDate: endDate || null,
      },
    })
  } catch (error) {
    console.error('Get global audit logs error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load global audit logs' })
  }}
