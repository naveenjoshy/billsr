import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { Customer } from '../models/Customer.js'
import { Route } from '../models/Route.js'

export const toRouteView = (route) => ({
  _id: String(route._id),
  name: route.name,
  description: route.description || '',
  customerIds: (route.customer_ids || []).map(String),
})

export async function createAgentRoute(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const name = String(req.body.name ?? '').trim()
    if (!name) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Route name is required.' })
    const description = String(req.body.description ?? '').trim()

    const route = await withAuditTransaction(async (session) => {
      const [created] = await Route.create([{ agent_id: agent._id, bank_id: agent.bank_id, name, description }], { session })
      await AuditLog.create([{
        bank_id: agent.bank_id,
        collection_name: 'routes',
        document_id: created._id,
        description: `Route "${name}" created`,
        changed_field: 'route',
        new_value: { name, description },
        updated_by: req.auth.sub,
      }], { session })
      return created
    })
    return res.status(HTTP_STATUS.CREATED).json({ route: toRouteView(route) })
  } catch (error) {
    console.error('createAgentRoute error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.GENERAL.SERVER_ERROR })
  }
}

// Replaces the route's full ordered customer list. Last write wins if two devices save at once.
export async function setAgentRouteCustomers(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid route ID.' })
    }
    const route = await Route.findOne({ _id: id, agent_id: agent._id })
    if (!route) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Route not found.' })

    const customerIds = [...new Set(req.body.customerIds)]
    if (!customerIds.every((cid) => typeof cid === 'string' && mongoose.isValidObjectId(cid))) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid customer ID in route.' })
    }
    const ownedCount = await Customer.countDocuments({ _id: { $in: customerIds }, agent_id: agent._id })
    if (ownedCount !== customerIds.length) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Some customers are not assigned to you.' })
    }

    // One transaction: the route change, the moves out of other routes, and the audit row all save together.
    // A customer belongs to one route at a time: moving them here removes them from the other routes.
    const saved = await withAuditTransaction(async (session) => {
      const current = await Route.findOne({ _id: route._id }).session(session)
      const otherRoutes = await Route.find({ agent_id: agent._id, _id: { $ne: current._id }, customer_ids: { $in: customerIds } })
        .select('name customer_ids').session(session).lean()
      await Route.updateMany(
        { agent_id: agent._id, _id: { $ne: current._id } },
        { $pull: { customer_ids: { $in: customerIds } } },
        { session },
      )
      const previousIds = (current.customer_ids || []).map(String)
      current.customer_ids = customerIds
      await current.save({ session })
      await AuditLog.create([{
        bank_id: agent.bank_id,
        collection_name: 'routes',
        document_id: current._id,
        description: `Route "${current.name}" customers changed (${customerIds.length} now)`,
        changed_field: 'customer_ids',
        previous_value: { customer_ids: previousIds, moved_from: otherRoutes.map((r) => ({ name: r.name, customer_ids: r.customer_ids.map(String) })) },
        new_value: { customer_ids: customerIds },
        updated_by: req.auth.sub,
      }], { session })
      return current
    })
    return res.json({ route: toRouteView(saved) })
  } catch (error) {
    console.error('setAgentRouteCustomers error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.GENERAL.SERVER_ERROR })
  }
}
