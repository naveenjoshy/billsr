import mongoose from 'mongoose'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { recordMove } from '../utils/customerMoves.js'
import { findOwnBank } from './bank.common.js'
import { emitToAgent, emitToBank } from '../realtime/socket.js'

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
    // Every customer moves only when no list is sent; an empty list moves nobody.
    if (customerIds != null) {
      const validIds = customerIds.filter((cid) => mongoose.isValidObjectId(cid))
      if (validIds.length === 0) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No valid customer IDs provided' })
      }
      filter._id = { $in: validIds }
    }

    const now = new Date()
    const justification = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Customer route reallocation'
    const count = await withAuditTransaction(async (session) => {
      const movedIds = (await Customer.find(filter).select('_id').session(session).lean()).map((c) => c._id)
      await recordMove(movedIds, sourceAgent._id, session)
      const { modifiedCount: count } = await Customer.updateMany(filter, {
        $set: {
          agent_id: targetAgent._id,
          'audit_trail.modified_at': now,
          'audit_trail.modified_by': req.auth.sub,
        },
      }, { session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'customers',
        document_id: targetAgent._id,
        description: `Reallocated ${count} customer(s) from ${sourceAgent.user_id?.name || 'Source Agent'} (${sourceAgent.user_id?.userID || ''}) to ${targetAgent.user_id?.name || 'Target Agent'} (${targetAgent.user_id?.userID || ''}). Note: ${justification}`,
        changed_field: 'agent_id',
        previous_value: String(sourceAgent._id),
        new_value: String(targetAgent._id),
        updated_by: req.auth.sub,
      }], { session })
      return count
    })

    const moved = { previousAgentId: String(sourceAgent._id), agentId: String(targetAgent._id), action: 'reallocated' }
    emitToAgent(sourceAgent._id, 'customer:updated', moved)
    emitToAgent(targetAgent._id, 'customer:updated', moved)
    emitToBank(bank._id, 'customer:updated', moved)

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
