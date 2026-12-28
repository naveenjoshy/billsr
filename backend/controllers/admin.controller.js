import mongoose from 'mongoose'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'

export async function listAdminAgents(req, res) {
  try {
    const { bankId } = req.query
    const filter = {}
    if (bankId && mongoose.isValidObjectId(bankId)) {
      filter.bank_id = bankId
    }
    const agents = await Agent.find(filter)
      .populate('user_id', 'userID name email is_active')
      .populate('bank_id', 'bank_name')
      .sort({ 'user_id.name': 1 })
      .lean()

    const list = agents
      .map((a) => ({
        _id: String(a._id),
        userID: a.user_id?.userID || 'AGENT',
        name: a.user_id?.name || 'Agent',
        email: a.user_id?.email || '',
        bankId: String(a.bank_id?._id || a.bank_id || ''),
        bankName: a.bank_id?.bank_name || 'Bank',
        phone: a.phone_no,
        status: a.user_id?.is_active === false ? 'Suspended' : 'Active',
      }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    res.json({ agents: list })
  } catch (error) {
    console.error('List admin agents error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load agents' })
  }
}

export async function listAdminCustomers(req, res) {
  try {
    const { agentId, bankId } = req.query
    const filter = {}
    if (agentId && mongoose.isValidObjectId(agentId)) {
      filter.agent_id = agentId
    }
    if (bankId && mongoose.isValidObjectId(bankId)) {
      filter.bank_id = bankId
    }

    // shortcut: the list shows the first 300 customers by name with no paging; narrow by bank or agent, and add paging when a bank passes about 250.
    const customers = await Customer.find(filter)
      .populate('bank_id', 'bank_name')
      .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'userID name' } })
      .sort({ name: 1 })
      .limit(300)
      .lean()

    const list = customers
      .map((c) => ({
        _id: String(c._id),
        name: c.name,
        shopName: c.shop_name || '',
        phone: c.phone,
        bankId: String(c.bank_id?._id || c.bank_id || ''),
        bankName: c.bank_id?.bank_name || 'Bank',
        agentId: String(c.agent_id?._id || c.agent_id || ''),
        agentName: c.agent_id?.user_id?.name || '',
        agentUserID: c.agent_id?.user_id?.userID || '',
      }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    res.json({ customers: list })
  } catch (error) {
    console.error('List admin customers error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load customers' })
  }
}
