import mongoose from 'mongoose'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { emitToBank } from '../realtime/socket.js'

// The phone keeps these for a later try: sign-in or bank block, rate limit, server trouble.
const isRefusal = (status) => status >= 400 && status < 500 && ![401, 403, 429].includes(status)

async function record(userId, body, reason) {
  const agent = await Agent.findOne({ user_id: userId }).select('bank_id').lean()
  if (!agent) return
  const clientTxId = String(body.clientTxId).slice(0, 100)
  const seen = { bank_id: agent.bank_id, collection_name: 'transactions', changed_field: 'offline_refused', 'new_value.client_tx_id': clientTxId }
  if (await AuditLog.exists(seen)) return
  const customer = mongoose.isValidObjectId(body.customerId)
    ? await Customer.findOne({ _id: body.customerId, bank_id: agent.bank_id }).select('name account_no').lean()
    : null
  const who = customer ? `"${customer.name}" (A/c ${customer.account_no ?? '—'})` : 'an unknown customer'
  const what = `${body.type === 'W' ? 'withdrawal' : 'deposit'} of ₹${Number(body.amount) || 0}`
  await AuditLog.create({
    bank_id: agent.bank_id,
    collection_name: 'transactions',
    document_id: agent._id,
    description: `Warning: offline ${what} for ${who}, collected ${String(body.transactTime).slice(0, 30)}, was refused and is not recorded. Reason: ${reason}`,
    changed_field: 'offline_refused',
    new_value: { client_tx_id: clientTxId, customer_id: String(body.customerId), amount: Number(body.amount) || 0, type: body.type ?? 'D' },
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
