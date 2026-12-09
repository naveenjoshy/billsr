import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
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

    const route = await Route.create({ agent_id: agent._id, bank_id: agent.bank_id, name, description })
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

    // A customer belongs to one route at a time: moving them here removes them from the other routes.
    await Route.updateMany(
      { agent_id: agent._id, _id: { $ne: route._id } },
      { $pull: { customer_ids: { $in: customerIds } } },
    )
    route.customer_ids = customerIds
    await route.save()
    return res.json({ route: toRouteView(route) })
  } catch (error) {
    console.error('setAgentRouteCustomers error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.GENERAL.SERVER_ERROR })
  }
}
