import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { User } from '../models/User.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { findOwnBank } from './bank.common.js'

// The agent profile fields an approval can change, as one snapshot for the audit row.
const agentProfileSnapshot = (user, agent) => ({
  name: user.name,
  email: user.email,
  phone_no: agent.phone_no,
  address: agent.address,
  agent_id_type: agent.agent_id_type ?? '',
  agent_id_number: agent.agent_id_number ?? '',
})

export async function approveAgentUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid agent ID' })
    }

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id })
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }
    if (!agent.pending_update?.requested_at) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No pending update found for this agent' })
    }

    const user = await User.findById(agent.user_id)
    if (!user) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const pending = agent.pending_update
    const changedSince = () => res.status(HTTP_STATUS.CONFLICT).json({ message: 'The agent changed this request. Refresh and check it again.' })
    // Copied now: clearing pending_update below also empties `pending`.
    const requestedAt = pending.requested_at
    // The bank approves only the version it was shown.
    if (new Date(req.body?.requestedAt).getTime() !== new Date(requestedAt).getTime()) return changedSince()
    const previous = agentProfileSnapshot(user, agent)
    if (pending.email && pending.email !== user.email) {
      const clash = await User.findOne({ email: pending.email, _id: { $ne: user._id } }).lean()
      if (clash) {
        return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.BANK.EMAIL_IN_USE })
      }
      user.email = pending.email
      user.email_verified = true
      user.email_verified_at = new Date()
    }
    if (pending.name) user.name = pending.name
    user.set('audit_trail.modified_at', new Date())

    if (pending.phone_no) agent.phone_no = pending.phone_no
    if (pending.address) agent.address = pending.address
    if (pending.agent_id_type !== undefined) agent.agent_id_type = pending.agent_id_type
    if (pending.agent_id_number !== undefined) agent.agent_id_number = pending.agent_id_number
    agent.pending_update = undefined
    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }
    const applied = await withAuditTransaction(async (session) => {
      // Fails if the agent resubmitted after the read above; a resubmission during this transaction conflicts with it.
      const same = await Agent.updateOne(
        { _id: agent._id, 'pending_update.requested_at': requestedAt },
        { $set: { 'audit_trail.modified_at': new Date() } },
        { session },
      )
      if (!same.matchedCount) return false
      await user.save({ session })
      await agent.save({ session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'agents',
        document_id: agent._id,
        description: `Bank approved profile details update for agent ${user.name} (${user.userID})`,
        changed_field: 'pending_update',
        previous_value: previous,
        new_value: agentProfileSnapshot(user, agent),
        updated_by: req.auth.sub,
      }], { session })
      return true
    })
    if (!applied) return changedSince()

    res.json({ message: `Approved profile update for ${user.name}.` })
  } catch (error) {
    console.error('approveAgentUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to approve agent update' })
  }
}

export async function rejectAgentUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid agent ID' })
    }

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id }).populate('user_id', 'name userID')
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }
    if (!agent.pending_update?.requested_at) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No pending update found for this agent' })
    }

    // A copy: clearing pending_update below would empty a reference to it.
    const rejected = agent.toObject().pending_update
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Rejected by bank'
    agent.pending_update = undefined
    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }
    await withAuditTransaction(async (session) => {
      await agent.save({ session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'agents',
        document_id: agent._id,
        description: `Bank rejected profile details update for agent ${agent.user_id?.name || ''} (${agent.user_id?.userID || ''}): ${reason}`,
        changed_field: 'pending_update',
        previous_value: rejected,
        updated_by: req.auth.sub,
      }], { session })
    })

    res.json({ message: `Rejected profile update for ${agent.user_id?.name || 'agent'}.` })
  } catch (error) {
    console.error('rejectAgentUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject agent update' })
  }
}

// Applies only the fields present in req.agentUpdate (validated by validateUpdateAgent).
