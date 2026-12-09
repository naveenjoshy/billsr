import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { toLatLng } from '../utils/geo.js'
import { deletePhotoIfReplaced, getPhotoUrl } from '../utils/s3.js'
import { verifyEmailVerificationToken } from '../utils/otp.js'
import { APPROACH_THRESHOLD, DAY_MS, buildBankAuditFilter, findOwnBank, licenseState, money, num } from './bank.common.js'
import { emitToAgent, emitToUser } from '../realtime/socket.js'

export async function listAgents(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const baseDate = req.query.date ? new Date(req.query.date) : new Date()
    const targetDate = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate
    const startOfDay = new Date(targetDate)
    startOfDay.setHours(0, 0, 0, 0)
    const endOfDay = new Date(targetDate)
    endOfDay.setHours(23, 59, 59, 999)

    let activeStart = startOfDay
    let activeEnd = endOfDay

    // If no specific date was queried and there are no transactions today in the bank,
    // look for the most recent transaction date so seeded/historical transactions are accurately reflected
    if (!req.query.date) {
      const todayCount = await Transaction.countDocuments({
        bank_id: bank._id,
        collect_date: { $gte: startOfDay, $lte: endOfDay },
      })
      if (todayCount === 0) {
        const latestTx = await Transaction.findOne({ bank_id: bank._id })
          .sort({ collect_date: -1 })
          .select('collect_date')
          .lean()
        if (latestTx?.collect_date) {
          const lDate = new Date(latestTx.collect_date)
          activeStart = new Date(lDate)
          activeStart.setHours(0, 0, 0, 0)
          activeEnd = new Date(lDate)
          activeEnd.setHours(23, 59, 59, 999)
        }
      }
    }

    const agents = await Agent.find({ bank_id: bank._id })
      .populate('user_id', 'userID name email is_active')
      .sort({ 'audit_trail.created_at': 1 })
      .lean()

    let rows = []
    if (agents.length > 0) {
      const now = Date.now()
      const agentIds = agents.map((a) => a._id)
      const maxDays = agents.reduce((max, a) => Math.max(max, Math.max(a.cash_holding_days || 1, 1)), 1)
      const minSince = new Date(now - maxDays * DAY_MS)

      const [cashRows, todayAgg, totalAgg, customerAgg, recentGroups] = await Promise.all([
        Transaction.find({
          bank_id: bank._id,
          agent_id: { $in: agentIds },
          transact_mode: 'C',
          transaction_status: { $ne: 'C' },
          handover_status: { $ne: 'handed_over' },
          collect_date: { $gte: minSince },
        })
          .select('agent_id transact_type transact_amt collect_date')
          .lean(),
        Transaction.aggregate([
          {
            $match: {
              bank_id: bank._id,
              agent_id: { $in: agentIds },
              transaction_status: { $ne: 'C' },
              collect_date: { $gte: activeStart, $lte: activeEnd },
            },
          },
          { $group: { _id: { agent_id: '$agent_id', type: '$transact_type' }, count: { $sum: 1 } } },
        ]),
        Transaction.aggregate([
          { $match: { bank_id: bank._id, agent_id: { $in: agentIds }, transaction_status: { $ne: 'C' } } },
          { $group: { _id: '$agent_id', count: { $sum: 1 } } },
        ]),
        Customer.aggregate([
          { $match: { agent_id: { $in: agentIds } } },
          { $group: { _id: '$agent_id', count: { $sum: 1 } } },
        ]),
        Transaction.aggregate([
          { $match: { bank_id: bank._id, agent_id: { $in: agentIds } } },
          { $sort: { collect_date: -1, _id: -1 } },
          {
            $group: {
              _id: '$agent_id',
              txs: {
                $push: {
                  _id: '$_id',
                  receipt_no: '$receipt_no',
                  transact_type: '$transact_type',
                  transaction_status: '$transaction_status',
                  transact_amt: '$transact_amt',
                  customer_id: '$customer_id',
                  collect_date: '$collect_date',
                },
              },
            },
          },
          { $project: { txs: { $slice: ['$txs', 4] } } },
        ]),
      ])

      const cashByAgent = new Map()
      for (const row of cashRows) {
        const key = String(row.agent_id)
        let list = cashByAgent.get(key)
        if (!list) {
          list = []
          cashByAgent.set(key, list)
        }
        list.push(row)
      }

      const todayByAgent = new Map()
      for (const row of todayAgg) {
        const key = String(row._id.agent_id)
        const entry = todayByAgent.get(key) || { D: 0, W: 0 }
        entry[row._id.type] = row.count
        todayByAgent.set(key, entry)
      }

      const totalByAgent = new Map(totalAgg.map((r) => [String(r._id), r.count]))
      const customersByAgent = new Map(customerAgg.map((r) => [String(r._id), r.count]))
      const recentByAgent = new Map(recentGroups.map((r) => [String(r._id), r.txs || []]))

      const recentCustomerIds = [
        ...new Set(
          recentGroups.flatMap((g) => (g.txs || []).map((tx) => tx.customer_id).filter(Boolean).map(String)),
        ),
      ]
      const recentCustomers = recentCustomerIds.length
        ? await Customer.find({ _id: { $in: recentCustomerIds } }).select('name account_no').lean()
        : []
      const customerMap = new Map(recentCustomers.map((c) => [String(c._id), c]))

      rows = await Promise.all(
        agents.map(async (agent) => {
          const agentKey = String(agent._id)
          const sinceMs = now - Math.max(agent.cash_holding_days || 1, 1) * DAY_MS
          let rawHeld = 0
          let oldestMs = Infinity
          for (const row of cashByAgent.get(agentKey) || []) {
            const txMs = new Date(row.collect_date).getTime()
            if (txMs < sinceMs) continue
            const amt = num(row.transact_amt)
            rawHeld += row.transact_type === 'D' ? amt : -amt
            if (txMs < oldestMs) oldestMs = txMs
          }

          const limit = num(agent.cash_holding_limit)
          const held = Math.max(rawHeld, 0)
          const durationDays =
            held > 0 && Number.isFinite(oldestMs) ? Math.floor((now - oldestMs) / DAY_MS) : 0
          const ratio = limit > 0 ? held / limit : 0
          const breached = ratio > 1 || (held > 0 && durationDays > agent.cash_holding_days)
          const todayBy = todayByAgent.get(agentKey) || { D: 0, W: 0 }
          const todayDeposits = todayBy.D ?? 0
          const todayWithdrawals = todayBy.W ?? 0
          const todayReceipts = todayDeposits + todayWithdrawals
          const totalReceipts = totalByAgent.get(agentKey) ?? 0
          const customers = customersByAgent.get(agentKey) ?? 0
          const recent = recentByAgent.get(agentKey) || []

          const branchName =
            agent.branch_name ||
            (agent.address && agent.address.includes(',') ? agent.address.split(',')[0].trim() : 'Central Market')
          const routeCode = `Route #CM-${(agent.user_id?.userID || agentKey).slice(-2).toUpperCase()}`

          return {
            _id: agentKey,
            agentCode: agent.user_id?.userID ?? agentKey.slice(-6).toUpperCase(),
            name: agent.user_id?.name ?? 'Unknown agent',
            email: agent.user_id?.email ?? null,
            isActive: agent.user_id?.is_active !== false,
            status: agent.user_id?.is_active === false ? 'suspended' : 'active',
            phone: agent.phone_no,
            address: agent.address,
            branch: branchName,
            route: routeCode,
            photoUrl: await getPhotoUrl('agent_photo', agent.agent_photo_url),
            idType: agent.agent_id_type ?? '',
            idNumber: agent.agent_id_number ?? '',
            idUrl: await getPhotoUrl('agent_id', agent.agent_id_url),
            limit,
            holdingDays: agent.cash_holding_days,
            held,
            excess: Math.max(held - limit, 0),
            ratio,
            durationDays,
            risk: breached ? 'breach' : ratio >= APPROACH_THRESHOLD ? 'warning' : 'safe',
            todayDeposits,
            todayWithdrawals,
            todayReceipts,
            totalReceipts,
            customers,
            passwordResetPending: agent.password_reset_flag === true,
            lastPasswordChange: agent.last_password_change_date ?? null,
            pendingUpdate: agent.pending_update?.requested_at ? agent.pending_update : null,
            printerId: `BT-PRN-${(agent.user_id?.userID || agentKey).slice(-4).toUpperCase()}`,
            gpsPing: `12m ago (${branchName.split(' ')[0] || 'Market'})`,
            recent: recent.map((tx) => {
              const cust = tx.customer_id ? customerMap.get(String(tx.customer_id)) : null
              return {
                _id: String(tx._id),
                receiptNo: tx.receipt_no,
                type: tx.transact_type,
                status: tx.transaction_status,
                amount: num(tx.transact_amt),
                customer: cust?.name ?? 'Unknown customer',
                accountNo: cust?.account_no ?? null,
                date: tx.collect_date,
              }
            }),
          }
        }),
      )
    }
    rows.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    const auditFilter = buildBankAuditFilter(bank._id)
    const [recentAuditLogs, recentSettlements] = await Promise.all([
      AuditLog.find(auditFilter)
        .sort({ updated_date: -1 })
        .limit(30)
        .lean(),
      Transaction.find({ bank_id: bank._id, transact_type: 'D' })
        .sort({ collect_date: -1 })
        .limit(20)
        .populate('agent_id', 'user_id')
        .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'userID name' } })
        .lean(),
    ])

    const auditEvents = [
      ...recentAuditLogs.map((log) => ({
        id: String(log._id),
        description: log.description || `Event logged in ${log.collection_name}`,
        timestamp: log.updated_date ? new Date(log.updated_date).toISOString() : new Date().toISOString(),
        date: log.updated_date ? new Date(log.updated_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        time: log.updated_date ? new Date(log.updated_date).toLocaleTimeString('en-GB') : '—',
        source: log.collection_name === 'transactions' ? 'System Core' : log.collection_name === 'customers' ? 'Route Manager' : 'Audit Watchdog',
        type:
          log.description?.toLowerCase().includes('breach') || log.description?.toLowerCase().includes('warn')
            ? 'warning'
            : log.action === 'SUSPEND' ? 'danger' : 'info',
      })),
      ...recentSettlements.map((tx) => ({
        id: String(tx._id),
        description: `Vault Settlement: ${tx.agent_id?.user_id?.userID || tx.agent_id?.user_id?.name || 'Agent'} deposited ${money(tx.transact_amt)} cash to teller #2`,
        timestamp: tx.collect_date ? new Date(tx.collect_date).toISOString() : new Date().toISOString(),
        date: tx.collect_date ? new Date(tx.collect_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        time: tx.collect_date ? new Date(tx.collect_date).toLocaleTimeString('en-GB') : '—',
        source: 'Teller Central',
        type: 'settlement',
      })),
    ].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 30)

    const { daysLeft, status } = licenseState(bank)
    const limits = rows.map((agent) => agent.limit)
    res.json({
      bank: { name: bank.bank_name, licenseExpiry: bank.license_expiry, daysLeft, status },
      summary: {
        totalAgents: rows.length,
        verifiedAgents: rows.filter((agent) => !agent.passwordResetPending).length,
        cashInField: rows.reduce((sum, agent) => sum + agent.held, 0),
        dailyTarget: limits.reduce((sum, value) => sum + value, 0),
        breachCount: rows.filter((agent) => agent.risk === 'breach').length,
        approachingCount: rows.filter((agent) => agent.risk === 'warning').length,
        maxLimit: Math.max(0, ...limits),
        minLimit: limits.length ? Math.min(...limits) : 0,
        maxHoldingDays: Math.max(0, ...rows.map((agent) => agent.holdingDays)),
      },
      agents: rows,
      auditEvents,
    })
  } catch (error) {
    console.error('Bank agents error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.AGENTS_ERROR })
  }
}

export async function updateAgentLimit(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const { limit, holdingDays } = req.body

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id })
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const previousLimit = agent.cash_holding_limit
    const previousDays = agent.cash_holding_days

    if (limit != null && !Number.isNaN(Number(limit))) {
      agent.cash_holding_limit = Number(limit)
    }
    if (holdingDays != null && !Number.isNaN(Number(holdingDays))) {
      agent.cash_holding_days = Math.max(1, Number.parseInt(holdingDays, 10))
    }

    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }

    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      description: `Cash holding parameters updated (limit: ${previousLimit} -> ${agent.cash_holding_limit}, days: ${previousDays} -> ${agent.cash_holding_days})`,
      changed_field: 'cash_holding_limit',
      previous_value: { limit: previousLimit, holdingDays: previousDays },
      new_value: { limit: agent.cash_holding_limit, holdingDays: agent.cash_holding_days },
      updated_by: req.auth.sub,
    })

    emitToAgent(agent._id, 'agent:updated', {
      agentId: String(agent._id),
      cashHoldingLimit: num(agent.cash_holding_limit),
      cashHoldingDays: agent.cash_holding_days,
    })

    res.json({ message: MESSAGES.BANK.AGENT_LIMIT_UPDATE_SUCCESS, agent })
  } catch (error) {
    console.error('Update agent limit error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.AGENT_LIMIT_UPDATE_FAILED })
  }
}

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
    await user.save()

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
    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      action: 'APPROVE',
      description: `Bank approved profile details update for agent ${user.name} (${user.userID})`,
      changed_field: 'pending_update',
      new_value: pending,
      updated_by: req.auth.sub,
    })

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

    const rejected = agent.pending_update
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Rejected by bank'
    agent.pending_update = undefined
    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }
    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      action: 'REJECT',
      description: `Bank rejected profile details update for agent ${agent.user_id?.name || ''} (${agent.user_id?.userID || ''}): ${reason}`,
      changed_field: 'pending_update',
      previous_value: rejected,
      updated_by: req.auth.sub,
    })

    res.json({ message: `Rejected profile update for ${agent.user_id?.name || 'agent'}.` })
  } catch (error) {
    console.error('rejectAgentUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject agent update' })
  }
}

// Applies only the fields present in req.agentUpdate (validated by validateUpdateAgent).
export async function updateAgent(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const agent = await Agent.findOne({ _id: id, bank_id: bank._id })
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const TRACKED_FIELDS = [
      'address', 'phone_no', 'agent_id_type', 'agent_id_number',
      'agent_photo_url', 'agent_id_url', 'cash_holding_limit', 'cash_holding_days',
    ]
    const previous = Object.fromEntries(TRACKED_FIELDS.map((key) => [key, agent[key]]))
    const changes = {}

    for (const key of TRACKED_FIELDS) {
      const value = req.agentUpdate[key]
      if (value !== undefined) {
        agent[key] = value
        changes[key] = value
      }
    }
    const changedFields = Object.keys(changes)
    if (!changedFields.length) {
      return res.json({ message: MESSAGES.BANK.AGENT_UPDATE_SUCCESS, agent })
    }

    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }

    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      description: `Agent details updated (${changedFields.join(', ')})`,
      changed_field: changedFields.join(','),
      previous_value: Object.fromEntries(changedFields.map((key) => [key, previous[key]])),
      new_value: Object.fromEntries(changedFields.map((key) => [key, changes[key]])),
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('agent_photo', previous.agent_photo_url, agent.agent_photo_url),
      deletePhotoIfReplaced('agent_id', previous.agent_id_url, agent.agent_id_url),
    ])

    res.json({ message: MESSAGES.BANK.AGENT_UPDATE_SUCCESS, agent })
  } catch (error) {
    console.error('Update agent error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.AGENT_UPDATE_FAILED })
  }
}

export async function setAgentSuspension(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const { suspend, reason } = req.body ?? {}
    if (typeof suspend !== 'boolean') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'suspend must be a boolean (true or false)' })
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : ''
    if (!trimmedReason) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: `Reason is required to ${suspend ? 'suspend' : 'reactivate'} an agent.`,
      })
    }

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id }).populate('user_id', 'userID name email is_active')
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const nextStatus = suspend ? 'Suspended' : 'Active'
    const previousActive = agent.user_id?.is_active !== false
    const previousStatus = previousActive ? 'Active' : 'Suspended'

    // Update User is_active
    if (agent.user_id?._id) {
      await User.updateOne(
        { _id: agent.user_id._id },
        { $set: { is_active: !suspend, 'audit_trail.modified_at': new Date() } },
      )
    }

    // Update Agent status & audit
    agent.status = nextStatus
    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }
    await agent.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      action: suspend ? 'SUSPEND' : 'ACTIVATE',
      description: `${agent.user_id?.name || 'Agent'} (${agent.user_id?.userID || ''}) was ${suspend ? 'suspended' : 'reactivated'}: ${trimmedReason}`,
      changed_field: 'status',
      previous_value: previousStatus,
      new_value: nextStatus,
      updated_by: req.auth.sub,
    })

    const customerCount = await Customer.countDocuments({ agent_id: agent._id, bank_id: bank._id })

    emitToAgent(agent._id, 'agent:updated', {
      agentId: String(agent._id),
      isActive: !suspend,
      status: nextStatus.toLowerCase(),
    })
    if (suspend && agent.user_id?._id) {
      emitToUser(agent.user_id._id, 'session:revoked', {
        reason: 'Your agent account has been suspended by the bank.',
      })
    }

    res.json({
      message: `Agent ${agent.user_id?.name || ''} has been ${suspend ? 'suspended' : 'reactivated'} successfully.`,
      agent: {
        _id: String(agent._id),
        name: agent.user_id?.name,
        agentCode: agent.user_id?.userID,
        isActive: !suspend,
        status: nextStatus.toLowerCase(),
        customers: customerCount,
      },
    })
  } catch (error) {
    console.error('Set agent suspension error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to update agent status' })
  }
}

export async function listAgentCustomers(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const agent = await Agent.findOne({ _id: id, bank_id: bank._id }).populate('user_id', 'userID name').lean()
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }

    const customers = await Customer.find({ agent_id: id, bank_id: bank._id })
      .select('_id name shop_name phone address location type')
      .sort({ name: 1 })
      .lean()

    res.json({
      agent: {
        _id: String(agent._id),
        name: agent.user_id?.name || 'Unknown agent',
        agentCode: agent.user_id?.userID || '',
      },
      customers: customers.map((c) => ({
        _id: String(c._id),
        name: c.name,
        shopName: c.shop_name || '',
        phone: c.phone || '',
        address: c.address || '',
        location: toLatLng(c.location),
        type: c.type || 'Retail',
      })),
      total: customers.length,
    })
  } catch (error) {
    console.error('List agent customers error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load agent customers' })
  }
}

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
    if (Array.isArray(customerIds) && customerIds.length > 0) {
      const validIds = customerIds.filter((cid) => mongoose.isValidObjectId(cid))
      if (validIds.length === 0) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No valid customer IDs provided' })
      }
      filter._id = { $in: validIds }
    }

    const now = new Date()
    const updateResult = await Customer.updateMany(filter, {
      $set: {
        agent_id: targetAgent._id,
        'audit_trail.modified_at': now,
        'audit_trail.modified_by': req.auth.sub,
      },
    })

    const count = updateResult.modifiedCount

    const justification = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Customer route reallocation'

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: targetAgent._id,
      action: 'REALLOCATE',
      description: `Reallocated ${count} customer(s) from ${sourceAgent.user_id?.name || 'Source Agent'} (${sourceAgent.user_id?.userID || ''}) to ${targetAgent.user_id?.name || 'Target Agent'} (${targetAgent.user_id?.userID || ''}). Note: ${justification}`,
      changed_field: 'agent_id',
      previous_value: String(sourceAgent._id),
      new_value: String(targetAgent._id),
      updated_by: req.auth.sub,
    })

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

export async function createAgent(req, res) {
  const { user: userInput, agent: agentInput, emailVerificationToken } = req.newAgent
  const actor = req.auth.sub
  let user
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    if (
      !verifyEmailVerificationToken(emailVerificationToken, {
        email: userInput.email,
        purpose: 'agent_onboard',
        requestedBy: actor,
      })
    ) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Please verify the agent email address with OTP before onboarding.',
        errors: { 'user.email': 'Email verification via OTP is required' },
      })
    }

    const clash = await User.findOne({
      $or: [{ email: userInput.email }, { userID: userInput.userID }],
    })
      .collation({ locale: 'en', strength: 2 })
      .lean()
    if (clash) {
      const field = clash.email?.toLowerCase() === userInput.email ? 'email' : 'userID'
      const label = field === 'email' ? 'Email' : 'User ID'
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: `${label} is already in use`,
        errors: { [`user.${field}`]: `${label} is already in use` },
      })
    }

    user = await User.create({
      userID: userInput.userID,
      name: userInput.name,
      email: userInput.email,
      email_verified: true,
      email_verified_at: new Date(),
      password_hash: await bcrypt.hash(userInput.password, 12),
      role: 'Agent',
    })

    const agent = await Agent.create({
      ...agentInput,
      user_id: user._id,
      bank_id: bank._id,
      password_reset_flag: true,
      audit_trail: { created_by: actor, modified_by: actor },
    })

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'agents',
      document_id: agent._id,
      description: 'Agent added',
      changed_field: 'agent',
      new_value: { userID: user.userID, bank_id: String(bank._id) },
      updated_by: actor,
    })

    res.status(HTTP_STATUS.CREATED).json({ agent: { _id: String(agent._id), userID: user.userID, name: user.name } })
  } catch (error) {
    // Without a transaction, remove the login record so no orphan user remains.
    if (user) await User.deleteOne({ _id: user._id }).catch(() => {})
    if (error?.code === 11000) {
      const field = Object.keys(error.keyPattern ?? {})[0]
      const labels = { userID: 'User ID', email: 'Email' }
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: `${labels[field] ?? 'A value'} is already in use`,
        errors: field in labels ? { [`user.${field}`]: `${labels[field]} is already in use` } : undefined,
      })
    }
    console.error('Create agent error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.CREATE_AGENT_ERROR })
  }
}
