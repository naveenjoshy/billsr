import crypto from 'crypto'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { emitToBank } from '../realtime/socket.js'

// What the agent and the bank admin both see, so the admin can tell which phone they are approving.
export const deviceCode = (hash) => hash.slice(0, 16).toUpperCase()

// The stored form of the phone id a request carries.
export const phoneHash = (req) => crypto.createHash('sha256').update(String(req.headers?.['x-device-id'] ?? '')).digest('hex')

// Agents sign in only from the one phone their bank has approved. Returns null when this request comes from it,
// otherwise the reply to send. A new phone is recorded as waiting for approval.
export async function deviceRefusal(req, userId) {
  const refuse = (message, code) => ({ status: HTTP_STATUS.FORBIDDEN, body: { message, code } })
  const agent = await Agent.findOne({ user_id: userId }).select('bank_id device device_request').lean()
  const id = req.headers?.['x-device-id'] ?? ''
  if (!agent || !/^[0-9a-f]{64}$/.test(id)) {
    return refuse('Agents can sign in only from their approved phone, using the Billsr Agent app.', 'DEVICE_REQUIRED')
  }
  const hash = phoneHash(req)
  if (agent.device?.hash === hash) return null
  if (agent.device_request?.hash !== hash) {
    const name = String(req.headers?.['x-device-name'] ?? '').replace(/[^\w .()-]/g, '').trim().slice(0, 60) || 'Unknown phone'
    await Agent.updateOne({ _id: agent._id }, { $set: { device_request: { hash, name, at: new Date() } } })
    await AuditLog.create({
      bank_id: agent.bank_id,
      collection_name: 'agents',
      document_id: agent._id,
      description: `Phone approval requested: ${name} (code ${deviceCode(hash)})`,
      changed_field: 'device_request',
      updated_by: userId,
    })
    emitToBank(agent.bank_id, 'agent:device_requested', { agentId: String(agent._id), deviceName: name })
  }
  return refuse(`This phone is waiting for your bank's approval. Device code: ${deviceCode(hash)}`, 'DEVICE_NOT_APPROVED')
}

// For requests only the approved phone may make, whatever the sign-in itself allowed.
export async function requireApprovedPhone(req, res, next) {
  const refused = await deviceRefusal(req, req.auth.sub)
  if (refused) return res.status(refused.status).json(refused.body)
  next()
}
