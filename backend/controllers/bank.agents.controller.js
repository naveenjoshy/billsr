import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { deviceCode } from '../utils/deviceApproval.js'
import { DeviceCredential } from '../models/DeviceCredential.js'
import { Session } from '../models/Session.js'
import { Customer } from '../models/Customer.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { toLatLng } from '../utils/geo.js'
import { isAgentCodeClash, randomAgentCode } from '../utils/receipt.js'
import { deletePhotoIfReplaced, getPhotoUrl } from '../utils/s3.js'
import { verifyEmailVerificationToken } from '../utils/otp.js'
import { APPROACH_THRESHOLD, DAY_MS, buildBankAuditFilter, findOwnBank, licenseState, netCashByAgent, num, toAuditEvent } from './bank.common.js'
import { emitToAgent, emitToUser } from '../realtime/socket.js'
import { sendIfDuplicateUser } from '../utils/duplicateUser.js'
import { istDayBounds } from '../utils/istDay.js'

// The day shown on the agents screen: the requested date, or today. When today has no entries, the latest entry's day.
async function resolveActiveDay(bank, query) {
  const baseDate = query.date ? new Date(query.date) : new Date()
  const { start: startOfDay, end: endOfDay } = istDayBounds(Number.isNaN(baseDate.getTime()) ? new Date() : baseDate)

  let activeStart = startOfDay
  let activeEnd = endOfDay

  // If no specific date was queried and there are no transactions today in the bank,
  // look for the most recent transaction date so seeded/historical transactions are accurately reflected
  if (!query.date) {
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
        ({ start: activeStart, end: activeEnd } = istDayBounds(latestTx.collect_date))
      }
    }
  }
  return { activeStart, activeEnd }
}

// Per-agent counts and recent entries used by the agent rows.
async function loadAgentActivity(bank, agentIds, activeStart, activeEnd) {
  const [todayAgg, totalAgg, customerAgg, recentGroups] = await Promise.all([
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
    // Newest four entries per agent, each read through the agent_id and collect_date index.
    // shortcut: one query per agent, fine for a bank with tens of agents; batch it if a bank grows past a few hundred agents.
    Promise.all(agentIds.map(async (agentId) => ({
      _id: agentId,
      txs: await Transaction.find({ bank_id: bank._id, agent_id: agentId })
        .sort({ collect_date: -1, _id: -1 })
        .limit(4)
        .select('receipt_no transact_type transaction_status transact_amt customer_id collect_date')
        .lean(),
    }))),
  ])

  const todayByAgent = new Map()
  for (const row of todayAgg) {
    const key = String(row._id.agent_id)
    const entry = todayByAgent.get(key) || { D: 0, W: 0 }
    entry[row._id.type] = row.count
    todayByAgent.set(key, entry)
  }

  const recentCustomerIds = [
    ...new Set(
      recentGroups.flatMap((g) => (g.txs || []).map((tx) => tx.customer_id).filter(Boolean).map(String)),
    ),
  ]
  const recentCustomers = recentCustomerIds.length
    ? await Customer.find({ _id: { $in: recentCustomerIds } }).select('name account_no').lean()
    : []

  return {
    todayByAgent,
    totalByAgent: new Map(totalAgg.map((r) => [String(r._id), r.count])),
    customersByAgent: new Map(customerAgg.map((r) => [String(r._id), r.count])),
    recentByAgent: new Map(recentGroups.map((r) => [String(r._id), r.txs || []])),
    customerMap: new Map(recentCustomers.map((c) => [String(c._id), c])),
  }
}

const toDeviceView = (device) =>
  device?.hash ? { code: deviceCode(device.hash), name: device.name, at: device.at } : null

// One agent's row on the bank's agents screen: cash held against the limit, today's and total activity, and recent entries.
async function buildAgentRow(agent, { netByAgent, todayByAgent, totalByAgent, customersByAgent, recentByAgent, customerMap, now }) {
  const agentKey = String(agent._id)
  const { rawHeld, oldestMs } = netByAgent.get(agentKey)
  const limit = num(agent.cash_holding_limit)
  const held = Math.max(rawHeld, 0)
  const durationDays =
    held > 0 && Number.isFinite(oldestMs) ? Math.floor((now - oldestMs) / DAY_MS) : 0
  const ratio = limit > 0 ? held / limit : 0
  const breached = ratio > 1 || (held > 0 && now - oldestMs > agent.cash_holding_days * DAY_MS)
  const todayBy = todayByAgent.get(agentKey) || { D: 0, W: 0 }
  const todayDeposits = todayBy.D ?? 0
  const todayWithdrawals = todayBy.W ?? 0
  const todayReceipts = todayDeposits + todayWithdrawals
  const totalReceipts = totalByAgent.get(agentKey) ?? 0
  const customers = customersByAgent.get(agentKey) ?? 0
  const recent = recentByAgent.get(agentKey) || []

  const branchName =
    agent.branch_name || (agent.address?.includes(',') ? agent.address.split(',')[0].trim() : null)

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
    device: toDeviceView(agent.device),
    deviceRequest: toDeviceView(agent.device_request),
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
}

// The bank's activity feed: recent audit events and recent deposits to the vault, newest first, at most 30.
export async function listAgents(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { activeStart, activeEnd } = await resolveActiveDay(bank, req.query)

    const agents = await Agent.find({ bank_id: bank._id })
      .populate('user_id', 'userID name email is_active')
      .sort({ 'audit_trail.created_at': 1 })
      .lean()

    let rows = []
    if (agents.length > 0) {
      const now = Date.now()
      const agentIds = agents.map((a) => a._id)
      const [netByAgent, activity] = await Promise.all([
        netCashByAgent(bank._id, agents),
        loadAgentActivity(bank, agentIds, activeStart, activeEnd),
      ])
      rows = await Promise.all(agents.map((agent) => buildAgentRow(agent, { netByAgent, now, ...activity })))
    }
    rows.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    const auditFilter = buildBankAuditFilter(bank._id)
    const recentAuditLogs = await AuditLog.find(auditFilter)
      .sort({ updated_date: -1 })
      .limit(30)
      .lean()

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
      auditEvents: recentAuditLogs.map(toAuditEvent),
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

    // A negative limit would switch off the over-limit warning.
    if (Number(limit) < 0) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Cash holding limit cannot be below 0.' })
    }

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

    await withAuditTransaction(async (session) => {
      await agent.save({ session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'agents',
        document_id: agent._id,
        description: `Cash holding parameters updated (limit: ${previousLimit} -> ${agent.cash_holding_limit}, days: ${previousDays} -> ${agent.cash_holding_days})`,
        changed_field: 'cash_holding_limit',
        previous_value: { limit: previousLimit, holdingDays: previousDays },
        new_value: { limit: agent.cash_holding_limit, holdingDays: agent.cash_holding_days },
        updated_by: req.auth.sub,
      }], { session })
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

    await withAuditTransaction(async (session) => {
      await agent.save({ session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'agents',
        document_id: agent._id,
        description: `Agent details updated (${changedFields.join(', ')})`,
        changed_field: changedFields.join(','),
        previous_value: Object.fromEntries(changedFields.map((key) => [key, previous[key]])),
        new_value: Object.fromEntries(changedFields.map((key) => [key, changes[key]])),
        updated_by: req.auth.sub,
      }], { session })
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

    // Update Agent status & audit
    agent.status = nextStatus
    agent.audit_trail = {
      ...agent.audit_trail,
      modified_by: req.auth.sub,
      modified_at: new Date(),
    }
    // The login block, the agent status and the audit row save together, or not at all.
    await withAuditTransaction(async (session) => {
      if (agent.user_id?._id) {
        await User.updateOne(
          { _id: agent.user_id._id },
          { $set: { is_active: !suspend, 'audit_trail.modified_at': new Date() } },
          { session },
        )
      }
      await agent.save({ session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'agents',
        document_id: agent._id,
        description: `${agent.user_id?.name || 'Agent'} (${agent.user_id?.userID || ''}) was ${suspend ? 'suspended' : 'reactivated'}: ${trimmedReason}`,
        changed_field: 'status',
        previous_value: previousStatus,
        new_value: nextStatus,
        updated_by: req.auth.sub,
      }], { session })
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

    // The receipt code must be unique within the bank; on a clash with another agent, draw again.
    // Each try is its own transaction, so a clashing try rolls back any partial write before the next try.
    let agent
    for (let attempt = 1; !agent; attempt++) {
      try {
        agent = await withAuditTransaction(async (session) => {
          const [created] = await Agent.create([{
            ...agentInput,
            user_id: user._id,
            bank_id: bank._id,
            receipt_code: randomAgentCode(),
            password_reset_flag: true,
            audit_trail: { created_by: actor, modified_by: actor },
          }], { session })
          await AuditLog.create([{
            bank_id: bank._id,
            collection_name: 'agents',
            document_id: created._id,
            description: 'Agent added',
            changed_field: 'agent',
            new_value: { userID: user.userID, bank_id: String(bank._id) },
            updated_by: actor,
          }], { session })
          return created
        })
      } catch (err) {
        if (!isAgentCodeClash(err) || attempt >= 10) throw err
      }
    }

    res.status(HTTP_STATUS.CREATED).json({ agent: { _id: String(agent._id), userID: user.userID, name: user.name } })
  } catch (error) {
    // Without a transaction, remove the login record so no orphan user remains.
    if (user) await User.deleteOne({ _id: user._id }).catch(() => {})
    if (sendIfDuplicateUser(error, res)) return
    console.error('Create agent error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.CREATE_AGENT_ERROR })
  }
}

// Approve or reject the phone waiting for approval, or remove the approved one. The code names the phone the
// admin looked at, so a request that arrived in the meantime is never approved by mistake.
export async function setAgentDevice(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const { action, code } = req.body
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }
    const done = { approve: 'approved', reject: 'rejected', remove: 'removed' }[action]
    if (!done) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'action must be approve, reject or remove' })
    }
    const agent = await Agent.findOne({ _id: id, bank_id: bank._id })
    if (!agent) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.AGENT_NOT_FOUND })
    }
    const source = action === 'remove' ? agent.device : agent.device_request
    if (!source?.hash || deviceCode(source.hash) !== code) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: 'That phone request has changed. Refresh and check again.' })
    }

    const { hash, name } = source
    const change = action === 'remove' ? { $unset: { device: 1 } } : { $unset: { device_request: 1 } }
    if (action === 'approve') change.$set = { device: { hash, name, at: new Date() } }

    const signOut = action !== 'reject'
    await withAuditTransaction(async (session) => {
      await Agent.updateOne({ _id: agent._id }, change, { session })
      // The phone this replaces or removes loses its sign-ins at once.
      if (signOut) {
        await Session.deleteMany({ user_id: agent.user_id }).session(session)
        await DeviceCredential.deleteMany({ user_id: agent.user_id }).session(session)
      }
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'agents',
        document_id: agent._id,
        description: `Phone ${done}: ${name} (code ${code})`,
        changed_field: 'device',
        updated_by: req.auth.sub,
      }], { session })
      // A sign-in from the old phone writes the agent too; it must not make this fail.
    }, { retryTransient: true })
    if (signOut) {
      emitToUser(agent.user_id, 'session:revoked', { reason: 'Your bank changed the phone approved for this account.' })
    }

    res.json({ message: `Phone ${done}.` })
  } catch (error) {
    console.error('Agent device error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Could not update the agent phone.' })
  }
}
