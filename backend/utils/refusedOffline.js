import mongoose from 'mongoose'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { emitToBank } from '../realtime/socket.js'
import { istDayKey, istDayStart } from './istDay.js'
import { withTxLock } from './txLock.js'

// Far above what one phone queues in a day; stops a made-up stream of refusals filling the bank's audit trail.
const MAX_WARNINGS_PER_DAY = 200

// The phone keeps these for a later try: sign-in or bank block, rate limit, server trouble.
const isRefusal = (status) => status >= 400 && status < 500 && ![401, 403, 429].includes(status)

async function record(userId, body, reason) {
  // The body has not been validated yet, and the apps always send a real customer id.
  if (!mongoose.isValidObjectId(body.customerId)) return
  const customerId = String(body.customerId)
  const type = body.type === 'W' ? 'W' : 'D'
  const agent = await Agent.findOne({ user_id: userId }).select('bank_id').lean()
  if (!agent) return
  // One at a time per agent, so parallel requests cannot all pass the daily limit.
  await withTxLock(`refused_${agent._id}`, () => save(userId, agent, { ...body, customerId, type }, reason))
}

async function save(userId, agent, { customerId, type, ...body }, reason) {
  const clientTxId = String(body.clientTxId).slice(0, 100)
  const seen = { bank_id: agent.bank_id, collection_name: 'transactions', changed_field: 'offline_refused', 'new_value.client_tx_id': clientTxId }
  if (await AuditLog.exists(seen)) return
  const today = { bank_id: agent.bank_id, collection_name: 'transactions', changed_field: 'offline_refused', updated_by: userId, updated_date: { $gte: istDayStart(istDayKey(new Date())) } }
  if ((await AuditLog.countDocuments(today)) >= MAX_WARNINGS_PER_DAY) {
    console.warn(`Refused offline entry not recorded: agent ${agent._id} reached today's warning limit.`)
    return
  }
  const customer = await Customer.findOne({ _id: customerId, bank_id: agent.bank_id }).select('name account_no').lean()
  const who = customer ? `"${customer.name}" (A/c ${customer.account_no ?? '—'})` : 'an unknown customer'
  const what = `${type === 'W' ? 'withdrawal' : 'deposit'} of ₹${Number(body.amount) || 0}`
  await AuditLog.create({
    bank_id: agent.bank_id,
    collection_name: 'transactions',
    document_id: agent._id,
    description: `Warning: offline ${what} for ${who}, collected ${String(body.transactTime).slice(0, 30)}, was refused and is not recorded. Reason: ${reason}`,
    changed_field: 'offline_refused',
    new_value: { client_tx_id: clientTxId, customer_id: customerId, amount: Number(body.amount) || 0, type },
    updated_by: userId,
  })
  emitToBank(agent.bank_id, 'transaction:offline_refused', { agentId: String(agent._id) })
}

// Money taken without signal stays only on the phone when the server refuses it, so the bank is told.
// Only queued entries carry transactTime.
export function recordRefusedOffline(req, res, next) {
  const { transactTime, clientTxId } = req.body ?? {}
  if (!transactTime || !clientTxId) return next()
  let reason = ''
  const json = res.json.bind(res)
  res.json = (data) => {
    reason = data?.message ?? ''
    return json(data)
  }
  res.on('finish', () => {
    if (isRefusal(res.statusCode)) record(req.auth.sub, req.body, reason).catch((err) => console.error('Refused offline entry not recorded:', err))
  })
  next()
}
