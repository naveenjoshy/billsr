import mongoose from 'mongoose'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { Handover } from '../models/Handover.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { emitToAgent, emitToBank, emitToUser } from '../realtime/socket.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { effectiveStatus } from './bank.common.js'
import { escapeRegex } from '../utils/regex.js'
import { istDayEnd, istDayKey, istDayStart } from '../utils/istDay.js'
import { sendIfLockBusy, withTxLock } from '../utils/txLock.js'
import { recalculateLaterBalances, sendIfShortfall } from './bank.transactions.controller.js'
import { summarizeHandoverTransactions } from '../utils/handoverTotals.js'

// shortcut: each list returns the newest 100 matches with no paging; the admin narrows with search and status.
const LIST_LIMIT = 100
const STATUSES = {
  receipts: ['A', 'P', 'C'],
  customers: ['A', 'I'],
  agents: ['Active', 'Suspended'],
  handovers: ['Verified', 'Pending'],
}

const searchRegex = (q) =>
  typeof q === 'string' && q.trim() ? new RegExp(escapeRegex(q.trim().slice(0, 100)), 'i') : null

async function listRecords(kind, rx, status, range) {
  if (kind === 'handovers') {
    const filter = {}
    if (status) filter.bank_verified = status === 'Verified' ? true : { $ne: true }
    if (range) filter.confirmed_at = range
    const rows = await Handover.find(filter)
      .sort({ confirmed_at: -1, _id: -1 })
      .limit(LIST_LIMIT)
      .select('from_date to_date agent_id bank_id bank_verified')
      .populate({ path: 'agent_id', select: 'user_id', populate: { path: 'user_id', select: 'name userID' } })
      .populate('bank_id', 'bank_name')
      .lean()
    return rows.map((h) => ({
      id: String(h._id),
      label: `${istDayKey(h.from_date)} to ${istDayKey(h.to_date)}`,
      detail: h.agent_id?.user_id?.name || '',
      bank: h.bank_id?.bank_name || '',
      status: h.bank_verified ? 'Verified' : 'Pending',
    }))
  }

  if (kind === 'receipts') {
    const filter = {}
    if (status) filter.transaction_status = status
    if (rx) filter.receipt_no = rx
    if (range) filter.collect_date = range
    const rows = await Transaction.find(filter)
      .sort({ collect_date: -1, _id: -1 })
      .limit(LIST_LIMIT)
      .select('receipt_no bank_id customer_id transact_type transact_amt transaction_status')
      .populate('bank_id', 'bank_name')
      .populate('customer_id', 'name')
      .lean()
    return rows.map((r) => ({
      id: String(r._id),
      label: `${r.receipt_no} · ${r.transact_type === 'D' ? 'Deposit' : 'Withdrawal'} ${Number(String(r.transact_amt))}`,
      detail: r.customer_id?.name || '',
      bank: r.bank_id?.bank_name || '',
      status: r.transaction_status,
    }))
  }

  if (kind === 'customers') {
    const filter = {}
    if (status) filter.status = status
    if (rx) filter.$or = [{ name: rx }, { account_no: rx }]
    if (range) filter.created_at = range
    const rows = await Customer.find(filter)
      .sort({ name: 1 })
      .limit(LIST_LIMIT)
      .select('name account_no bank_id status')
      .populate('bank_id', 'bank_name')
      .lean()
    return rows.map((c) => ({
      id: String(c._id),
      label: c.name,
      detail: c.account_no || '',
      bank: c.bank_id?.bank_name || '',
      status: c.status,
    }))
  }

  // One bounded query: the date and search filters run in the database, and the limit applies to the matched agents.
  const agentMatch = range ? { 'audit_trail.created_at': range } : {}
  // Every agent record belongs to a user with the Agent role, so the role itself is not checked again here.
  const userMatch = {}
  if (rx) userMatch.$or = [{ 'user.name': rx }, { 'user.userID': rx }]
  if (status) userMatch['user.is_active'] = status === 'Active' ? { $ne: false } : false
  // Without search or status, the newest agents are taken first, so only those are joined to users.
  const newestFirst = rx || status ? [] : [{ $sort: { _id: -1 } }, { $limit: LIST_LIMIT }]
  // shortcut: a search or status filter joins every agent before filtering, fine up to a few thousand agents; move the name match into the first $match when that grows.
  const agents = await Agent.aggregate([
    { $match: agentMatch },
    ...newestFirst,
    { $lookup: { from: User.collection.name, localField: 'user_id', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' },
    { $match: userMatch },
    { $sort: { _id: -1 } },
    { $limit: LIST_LIMIT },
    { $lookup: { from: Bank.collection.name, localField: 'bank_id', foreignField: '_id', as: 'bank' } },
    { $unwind: { path: '$bank', preserveNullAndEmptyArrays: true } },
  ])
  return agents.map((a) => ({
    id: String(a._id),
    label: a.user.name || 'Agent',
    detail: a.user.userID || '',
    bank: a.bank?.bank_name || '',
    status: a.user.is_active === false ? 'Suspended' : 'Active',
  }))
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

// Day range in India time from the from and to values. A single date means that one day. Null when neither is given.
function parseDayRange(from, to) {
  if (!from && !to) return null
  const start = from || to
  const end = to || from
  if (typeof start !== 'string' || typeof end !== 'string') return 'invalid'
  if (!DAY.test(start) || !DAY.test(end) || Number.isNaN(Date.parse(`${start}T00:00:00Z`)) || start > end) return 'invalid'
  return { $gte: istDayStart(start), $lte: istDayEnd(end) }
}

export async function listAdminRecords(req, res) {
  try {
    const { kind } = req.query
    if (!STATUSES[kind]) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Type must be receipts, customers or agents.' })
    }
    const status = STATUSES[kind].includes(req.query.status) ? req.query.status : null
    const range = parseDayRange(req.query.from, req.query.to)
    if (range === 'invalid') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Dates must be YYYY-MM-DD, and From must not be after To.' })
    }
    res.json({ records: await listRecords(kind, searchRegex(req.query.q), status, range) })
  } catch (error) {
    console.error('List admin records error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load records.' })
  }
}

// Receipt: same lock and balance recalculation as the bank cancel path. Restoring a cancelled receipt recomputes it too.
async function setReceiptStatus(id, status, note, actor) {
  const head = await Transaction.findById(id).select('customer_id scheme_id').lean()
  if (!head) return null
  return withTxLock(`${head.customer_id}_${head.scheme_id}`, async (session) => {
    const tx = await Transaction.findById(id).session(session)
    if (!tx) return null
    const previous = tx.transaction_status
    if (previous === status) return { id, status, unchanged: true }
    tx.transaction_status = status
    await tx.save({ session })
    await recalculateLaterBalances(tx.toObject(), session)
    // A receipt in a handover changed: recalculate the handover's totals from its live receipts.
    // A verified handover goes back to unverified, so the bank checks the corrected figures.
    let reopenedHandoverId = null
    if (tx.handover_id) {
      const live = await Transaction.find({ handover_id: tx.handover_id, transaction_status: { $ne: 'C' } })
        .select('transact_type transact_mode transact_amt collect_date')
        .session(session)
        .lean()
      const totals = summarizeHandoverTransactions(live)
      const before = await Handover.findOneAndUpdate(
        { _id: tx.handover_id },
        { $set: {
          collected: totals.collected,
          payouts: totals.payouts,
          cash_in_hand: totals.cashInHand,
          transaction_count: totals.transactionCount,
          bank_verified: false,
          bank_verified_by: null,
          bank_verified_at: null,
        } },
        { session },
      ).lean()
      if (before) {
        if (before.bank_verified) reopenedHandoverId = tx.handover_id
        await AuditLog.create([{
          bank_id: tx.bank_id,
          collection_name: 'handovers',
          document_id: tx.handover_id,
          description: `Receipt ${tx.receipt_no} changed by the system administrator; handover totals recalculated${before.bank_verified ? ' and the bank must verify it again' : ''}`,
          changed_field: 'cash_in_hand',
          previous_value: before.cash_in_hand,
          new_value: totals.cashInHand,
          updated_by: actor,
        }], { session })
      }
    }
    await AuditLog.create([{
      bank_id: tx.bank_id,
      collection_name: 'transactions',
      document_id: tx._id,
      description: `System administrator changed receipt ${tx.receipt_no} status: ${note}`,
      changed_field: 'transaction_status',
      previous_value: previous,
      new_value: status,
      updated_by: actor,
    }], { session })
    return { id, status, unchanged: false, bankId: tx.bank_id, agentId: tx.agent_id, receiptNo: tx.receipt_no, reopenedHandoverId }
  })
}

async function setCustomerStatus(id, status, note, actor) {
  // Same lock as the bank status change, so the two cannot interleave.
  return withTxLock(`pending_${id}`, async (session) => {
    const customer = await Customer.findById(id).session(session)
    if (!customer) return null
    const previous = customer.status || 'A'
    if (previous === status) return { id, status, unchanged: true }
    // Neither direction: Pending to Inactive to Active would skip the bank's approval.
    if (!['A', 'I'].includes(effectiveStatus(customer))) {
      return { error: 'This customer is waiting for bank approval. The bank must approve it first.' }
    }
    customer.status = status
    customer.deactivation_reason = status === 'I' ? note : null
    if (status === 'A') customer.is_approved = true
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = actor
    await customer.save({ session })
    await AuditLog.create([{
      bank_id: customer.bank_id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `System administrator set customer "${customer.name}" to ${status === 'I' ? 'inactive' : 'active'}: ${note}`,
      changed_field: 'status',
      previous_value: previous,
      new_value: status,
      updated_by: actor,
    }], { session })
    return { id, status, unchanged: false, agentId: customer.agent_id, bankId: customer.bank_id }
  })
}

async function setAgentStatus(id, status, note, actor) {
  const agent = await Agent.findById(id).populate('user_id', 'name userID is_active')
  if (!agent || !agent.user_id) return null
  const suspend = status === 'Suspended'
  const previous = suspend ? 'Active' : 'Suspended'
  // Same lock as the other status setters. The user update only matches when the agent is in the other state.
  return withTxLock(`agent_${agent._id}`, async (session) => {
    const { modifiedCount } = await User.updateOne(
      { _id: agent.user_id._id, is_active: suspend ? { $ne: false } : false },
      { $set: { is_active: !suspend, 'audit_trail.modified_at': new Date() } },
      { session },
    )
    if (modifiedCount === 0) return { id, status, unchanged: true }
    await Agent.updateOne(
      { _id: agent._id },
      { $set: { status, 'audit_trail.modified_by': actor, 'audit_trail.modified_at': new Date() } },
      { session },
    )
    await AuditLog.create([{
      bank_id: agent.bank_id,
      collection_name: 'agents',
      document_id: agent._id,
      description: `System administrator ${suspend ? 'suspended' : 'reactivated'} agent ${agent.user_id.name} (${agent.user_id.userID}): ${note}`,
      changed_field: 'status',
      previous_value: previous,
      new_value: status,
      updated_by: actor,
    }], { session })
    return { id, status, unchanged: false, agentId: agent._id, bankId: agent.bank_id, userId: agent.user_id._id }
  })
}

// Bank verification of a handover. The update matches only a handover in the other state, so repeats change nothing.
async function setHandoverStatus(id, status, note, actor) {
  const handover = await Handover.findById(id).select('agent_id bank_id').lean()
  if (!handover) return null
  const verified = status === 'Verified'
  return withAuditTransaction(async (session) => {
    const result = await Handover.updateOne(
      { _id: id, bank_verified: verified ? { $ne: true } : true },
      { $set: verified
        ? { bank_verified: true, bank_verified_by: actor, bank_verified_at: new Date() }
        : { bank_verified: false, bank_verified_by: null, bank_verified_at: null } },
      { session },
    )
    if (result.matchedCount === 0) return { id, status, unchanged: true }
    await AuditLog.create([{
      bank_id: handover.bank_id,
      collection_name: 'handovers',
      document_id: handover._id,
      description: `System administrator set handover to ${status === 'Verified' ? 'verified' : 'pending verification'}: ${note}`,
      changed_field: 'bank_verified',
      previous_value: !verified,
      new_value: verified,
      updated_by: actor,
    }], { session })
    return { id, status, unchanged: false, agentId: handover.agent_id, bankId: handover.bank_id }
  }, { retryTransient: true })
}

const SETTERS = {
  receipts: setReceiptStatus,
  customers: setCustomerStatus,
  agents: setAgentStatus,
  handovers: setHandoverStatus,
}

export async function updateAdminRecordStatus(req, res) {
  try {
    const { kind, id } = req.params
    const { status, reason } = req.body ?? {}
    if (!SETTERS[kind]) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Type must be receipts, customers or agents.' })
    }
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid record id.' })
    }
    if (!STATUSES[kind].includes(status)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: `Status must be one of ${STATUSES[kind].join(', ')}.` })
    }
    const note = typeof reason === 'string' ? reason.trim() : ''
    if (!note) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'A reason is required.' })
    }

    const result = await SETTERS[kind](id, status, note.slice(0, 500), req.auth.sub)
    if (!result) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Record not found.' })
    if (result.error) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: result.error })

    if (!result.unchanged) {
      if (kind === 'receipts') {
        const payload = { transactionId: id, receiptNo: result.receiptNo, status: result.status }
        emitToAgent(result.agentId, 'transaction:status_updated', payload)
        emitToBank(result.bankId, 'transaction:cancellation_updated', payload)
        if (result.reopenedHandoverId) emitToBank(result.bankId, 'handover:submitted', { handoverId: String(result.reopenedHandoverId) })
      } else if (kind === 'customers') {
        const payload = { customerId: id, status: result.status }
        emitToAgent(result.agentId, 'customer:updated', payload)
        emitToBank(result.bankId, 'customer:updated', payload)
      } else if (kind === 'handovers') {
        const payload = { handoverId: id, bankVerified: result.status === 'Verified' }
        if (payload.bankVerified) emitToAgent(result.agentId, 'handover:verified', payload)
        emitToBank(result.bankId, 'handover:submitted', { handoverId: id })
      } else {
        const payload = { agentId: String(result.agentId), isActive: result.status === 'Active', status: result.status.toLowerCase() }
        emitToAgent(result.agentId, 'agent:updated', payload)
        emitToBank(result.bankId, 'agent:updated', payload)
        if (result.status === 'Suspended') {
          emitToUser(result.userId, 'session:revoked', { reason: 'Your agent account has been suspended by the administrator.' })
        }
      }
    }
    res.json({ record: { id: result.id, status: result.status }, unchanged: result.unchanged })
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    if (sendIfShortfall(error, res)) return
    console.error('Update admin record status error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to update status.' })
  }
}
