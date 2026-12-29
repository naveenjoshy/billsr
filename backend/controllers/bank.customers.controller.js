import mongoose from 'mongoose'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { findOwnBank } from './bank.common.js'
import { sendIfLockBusy, withTxLock } from '../utils/txLock.js'
import { emitToAgent, emitToBank } from '../realtime/socket.js'
import { recordMove } from '../utils/customerMoves.js'

export async function reallocateSingleCustomer(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const { targetAgentId, reason } = req.body ?? {}

    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(targetAgentId)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid customer ID and target agent ID are required' })
    }

    const afterCommit = await withTxLock(`pending_${id}`, async (session) => {
      const [customer, targetAgent] = await Promise.all([
        Customer.findOne({ _id: id, bank_id: bank._id }).populate({ path: 'agent_id', populate: { path: 'user_id', select: 'name userID' } }),
        Agent.findOne({ _id: targetAgentId, bank_id: bank._id }).populate('user_id', 'name userID is_active status').lean(),
      ])

      if (!customer) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found in your bank' })
      if (!targetAgent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Target agent not found in your bank' })
      if (targetAgent.user_id?.is_active === false) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Cannot reallocate customers to a suspended agent' })
      }

      const previousAgentName = customer.agent_id?.user_id?.name || 'Previous Agent'
      const targetAgentName = targetAgent.user_id?.name || 'Target Agent'

      const previousAgentId = customer.agent_id?._id || customer.agent_id
      if (previousAgentId && String(previousAgentId) !== String(targetAgent._id)) {
        await recordMove([customer._id], previousAgentId, session)
      }
      customer.agent_id = targetAgent._id
      customer.audit_trail.modified_at = new Date()
      customer.audit_trail.modified_by = req.auth.sub
      await customer.save({ session })

      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'customers',
        document_id: customer._id,
        description: `Customer "${customer.name}" reallocated from ${previousAgentName} to ${targetAgentName}. Reason: ${reason || 'Route rebalance'}`,
        changed_field: 'agent_id',
        previous_value: String(previousAgentId || ''),
        new_value: String(targetAgent._id),
        updated_by: req.auth.sub,
      }], { session })

      const reallocPayload = {
        customerId: String(customer._id),
        previousAgentId: String(previousAgentId || ''),
        agentId: String(targetAgent._id),
        action: 'reallocated',
      }
      // Sent only after the commit, so a failed save never reports success.
      return () => {
        if (previousAgentId) emitToAgent(previousAgentId, 'customer:updated', reallocPayload)
        emitToAgent(targetAgent._id, 'customer:updated', reallocPayload)
        emitToBank(bank._id, 'customer:updated', reallocPayload)

        res.json({
          message: `Customer "${customer.name}" successfully reallocated to ${targetAgentName}.`,
          customer: {
            _id: String(customer._id),
            name: customer.name,
            agentId: String(targetAgent._id),
          },
        })
      }
    })
    if (typeof afterCommit === 'function') afterCommit()
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('reallocateSingleCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reallocate customer' })
  }
}
