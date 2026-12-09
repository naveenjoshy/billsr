import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { toLatLng } from '../utils/geo.js'
import { checkAccountNo, sendIfDuplicateAccount } from '../utils/accountNo.js'
import { deletePhotoIfReplaced, getPhotoUrl, isPhotoKeyOrEmpty } from '../utils/s3.js'
import { isValidEmail, normalizeEmail, verifyEmailVerificationToken } from '../utils/otp.js'
import { escapeRegex } from '../utils/regex.js'
import { findOwnBank } from './bank.common.js'
import { emitToAgent, emitToBank } from '../realtime/socket.js'

export async function getPendingCustomerApprovalsCount(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const count = await Customer.countDocuments({
      bank_id: bank._id,
      status: { $nin: ['I', 'R'] },
      $or: [
        { status: 'P' },
        { approval_status: { $in: ['PENDING_ENROLLMENT', 'PENDING_UPDATE'] } },
        { pending_update: { $ne: null } },
      ],
    })

    res.json({ count })
  } catch (error) {
    console.error('getPendingCustomerApprovalsCount error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to fetch pending customer approvals count' })
  }
}

// Effective status of a customer. Old records may have no status, so fall back to is_approved.
const EFF_STATUS = { $ifNull: ['$status', { $cond: [{ $ne: ['$is_approved', false] }, 'A', 'P'] }] }

// Bucket used for the KPI counts. Same order and rules as the list's row status.
const COUNT_BUCKET = {
  $switch: {
    branches: [
      { case: { $eq: ['$_effStatus', 'I'] }, then: 'inactive' },
      { case: { $eq: ['$_effStatus', 'R'] }, then: 'rejected' },
      {
        case: {
          $or: [
            { $eq: ['$_effStatus', 'P'] },
            { $and: [{ $ne: ['$_effStatus', 'A'] }, { $eq: ['$approval_status', 'PENDING_ENROLLMENT'] }] },
          ],
        },
        then: 'pendingEnrollment',
      },
      {
        case: {
          $or: [
            { $eq: ['$approval_status', 'PENDING_UPDATE'] },
            { $ne: [{ $ifNull: ['$pending_update', null] }, null] },
          ],
        },
        then: 'pendingUpdate',
      },
    ],
    default: 'active',
  },
}

// Filter for the bank's customer directory: status, approval state, agent and free-text search.
function buildCustomerDirectoryFilter(bank, { search, status, approval, agentId }) {
  const filter = { bank_id: bank._id }

  if (status && status !== 'all') {
    filter.status = status
  }

  if (approval === 'pending') {
    filter.status = { $nin: ['I', 'R'] }
    filter.$or = [
      { status: 'P' },
      { approval_status: { $in: ['PENDING_ENROLLMENT', 'PENDING_UPDATE'] } },
      { pending_update: { $ne: null } },
    ]
  } else if (approval === 'pending_enrollment') {
    filter.status = { $nin: ['I', 'R', 'A'] }
    filter.$or = [
      { status: 'P' },
      { approval_status: 'PENDING_ENROLLMENT' },
    ]
  } else if (approval === 'pending_update') {
    filter.status = { $nin: ['I', 'R'] }
    filter.$or = [
      { approval_status: 'PENDING_UPDATE' },
      { pending_update: { $ne: null } },
    ]
  }

  if (agentId && agentId !== 'all' && mongoose.isValidObjectId(agentId)) {
    filter.agent_id = new mongoose.Types.ObjectId(agentId)
  }

  if (search && search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), 'i')
    filter.$or = [
      { name: regex },
      { shop_name: regex },
      { phone: regex },
      { email: regex },
    ]
  }
  return filter
}

// One page of customers, sorted by urgency bucket (pending enrolment, pending update, active, inactive) then name.
function fetchCustomerPage(filter, skip, limit) {
  return Customer.aggregate([
    { $match: filter },
    {
      $addFields: {
        _effStatus: EFF_STATUS,
        _sortName: { $toLower: { $ifNull: ['$name', ''] } },
      },
    },
    {
      $addFields: {
        _sortBucket: {
          $switch: {
            branches: [
              {
                case: { $eq: ['$_effStatus', 'I'] },
                then: 3,
              },
              {
                case: {
                  $or: [
                    { $eq: ['$_effStatus', 'P'] },
                    {
                      $and: [
                        { $ne: ['$_effStatus', 'A'] },
                        { $eq: ['$approval_status', 'PENDING_ENROLLMENT'] },
                      ],
                    },
                  ],
                },
                then: 0,
              },
              {
                case: {
                  $or: [
                    { $eq: ['$approval_status', 'PENDING_UPDATE'] },
                    { $ne: [{ $ifNull: ['$pending_update', null] }, null] },
                  ],
                },
                then: 1,
              },
            ],
            default: 2,
          },
        },
      },
    },
    { $sort: { _sortBucket: 1, _sortName: 1, _id: 1 } },
    { $skip: skip },
    { $limit: limit },
  ])
}

// Lookups keyed by customer (and customer + scheme) for the directory rows.
function indexCustomerDetails(customerSchemes, latestSchemeBalances, customerTxStats) {
  const schemeGroup = new Map()
  customerSchemes.forEach((cs) => {
    const cid = String(cs.customer_id)
    if (!schemeGroup.has(cid)) schemeGroup.set(cid, [])
    schemeGroup.get(cid).push(cs)
  })

  const schemeBalMap = new Map()
  latestSchemeBalances.forEach((row) => {
    const key = `${String(row._id.customer_id)}_${String(row._id.scheme_id)}`
    if (!schemeBalMap.has(key) && row.new_balance != null) {
      schemeBalMap.set(key, Number(row.new_balance))
    }
  })

  const txStatsMap = new Map()
  customerTxStats.forEach((row) => {
    txStatsMap.set(String(row._id), {
      totalDeposits: row.totalDeposits || 0,
      totalWithdrawals: row.totalWithdrawals || 0,
      txCount: row.txCount || 0,
      lastTxDate: row.lastTxDate || null,
    })
  })
  return { schemeGroup, schemeBalMap, txStatsMap }
}

// One customer row in the directory: enrolled schemes, balances, status and photos.
async function buildCustomerDirectoryRow(c, { schemeGroup, schemeBalMap, txStatsMap }) {
  const cid = String(c._id)
  const csList = schemeGroup.get(cid) || []
  const enrolledSchemes = csList
    .filter((cs) => cs.scheme_id)
    .map((cs) => {
      const sId = String(cs.scheme_id._id || cs.scheme_id)
      const bal = schemeBalMap.get(`${cid}_${sId}`) ?? (cs.scheme_opening_amount != null ? Number(cs.scheme_opening_amount) : 0)
      const mTarget = cs.monthly_target != null ? Number(cs.monthly_target) : 15000
      return {
        _id: sId,
        schemeId: sId,
        name: cs.scheme_id.scheme_name,
        permittedOperation: cs.scheme_id.permitted_operation || 'A',
        balance: bal,
        monthlyTarget: mTarget,
      }
    })

  const totalBalance = enrolledSchemes.reduce((sum, s) => sum + s.balance, 0)
  const stats = txStatsMap.get(cid) || { totalDeposits: 0, totalWithdrawals: 0, txCount: 0, lastTxDate: null }

  // Formulate effective status and approval status
  const effStatus = c.status || (c.is_approved !== false ? 'A' : 'P')
  const effApproval = c.pending_update != null
    ? 'PENDING_UPDATE'
    : effStatus === 'A'
      ? 'APPROVED'
      : (c.approval_status || (effStatus === 'P' ? 'PENDING_ENROLLMENT' : 'APPROVED'))

  const agentUser = c.agent_id?.user_id
  const assignedAgent = c.agent_id ? {
    _id: String(c.agent_id._id),
    name: agentUser?.name ?? null,
    agentCode: agentUser?.userID ?? null,
    isActive: agentUser?.is_active !== false,
  } : null

  return {
    _id: cid,
    accountNo: c.account_no ?? null,
    name: c.name,
    shopName: c.shop_name || '',
    phone: c.phone || '',
    email: c.email || '',
    address: c.address || '',
    location: toLatLng(c.location),
    type: c.type ?? null,
    status: effStatus,
    approvalStatus: effApproval,
    isApproved: effStatus === 'A' || (c.is_approved === true && effStatus !== 'P' && effStatus !== 'I' && effStatus !== 'R'),
    pendingUpdate: c.pending_update || null,
    customerPhotoUrl: await getPhotoUrl('customer_photo', c.customer_photo_url),
    shopPhotoUrl: await getPhotoUrl('shop_photo', c.shop_photo_url),
    rejectionReason: c.rejection_reason || null,
    deactivationReason: c.deactivation_reason || null,
    createdAt: c.audit_trail?.created_at || c._id.getTimestamp(),
    assignedAgent,
    enrolledSchemes,
    enrolledSchemeIds: enrolledSchemes.map((s) => s.schemeId),
    schemeTargets: Object.fromEntries(enrolledSchemes.map((s) => [s.schemeId, s.monthlyTarget])),
    totalBalance,
    stats,
  }
}

// KPI counts across the whole bank customer base, from one grouped count.
function customerCounts(bankCountRows) {
  const tally = Object.fromEntries(bankCountRows.map((r) => [r._id, r.n]))
  const pendingEnrollment = tally.pendingEnrollment ?? 0
  const pendingUpdate = tally.pendingUpdate ?? 0
  return {
    total: bankCountRows.reduce((sum, r) => sum + r.n, 0),
    active: tally.active ?? 0,
    pendingEnrollment,
    pendingUpdate,
    pendingTotal: pendingEnrollment + pendingUpdate,
    inactive: tally.inactive ?? 0,
    rejected: tally.rejected ?? 0,
  }
}

export async function listBankCustomers(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const {
      search = '',
      status = 'all',
      approval = 'all',
      agentId = 'all',
      page = 1,
      pageSize = 15,
    } = req.query ?? {}

    const filter = buildCustomerDirectoryFilter(bank, { search, status, approval, agentId })
    const pg = Math.max(Number(page) || 1, 1)
    const limit = Math.min(Math.max(Number(pageSize) || 15, 1), 100)
    const skip = (pg - 1) * limit

    const [rawCustomers, totalFiltered, bankCountRows, bankAgents, bankSchemes] = await Promise.all([
      fetchCustomerPage(filter, skip, limit),
      Customer.countDocuments(filter),
      Customer.aggregate([
        { $match: { bank_id: bank._id } },
        { $addFields: { _effStatus: EFF_STATUS } },
        { $group: { _id: COUNT_BUCKET, n: { $sum: 1 } } },
      ]),
      Agent.find({ bank_id: bank._id })
        .populate('user_id', 'userID name is_active')
        .lean(),
      Scheme.find({ bank_id: bank._id, status: 'A' })
        .select('scheme_name scheme_description permitted_operation')
        .lean(),
    ])

    const customers = await Customer.populate(rawCustomers, {
      path: 'agent_id',
      populate: { path: 'user_id', select: 'userID name is_active status' },
    })

    // Fetch schemes, latest per-(customer, scheme) balances, and per-customer summary totals
    const customerIds = customers.map((c) => c._id)
    const [customerSchemes, latestSchemeBalances, customerTxStats] = await Promise.all([
      CustomerScheme.find({ customer_id: { $in: customerIds } }).populate('scheme_id').lean(),
      customerIds.length > 0
        ? Transaction.aggregate([
            {
              $match: {
                customer_id: { $in: customerIds },
                transaction_status: { $ne: 'C' },
                'balance_snapshot.new_balance': { $ne: null },
              },
            },
            { $sort: { collect_date: -1, _id: -1 } },
            {
              $group: {
                _id: { customer_id: '$customer_id', scheme_id: '$scheme_id' },
                new_balance: { $first: '$balance_snapshot.new_balance' },
              },
            },
          ]).allowDiskUse(true)
        : Promise.resolve([]),
      customerIds.length > 0
        ? Transaction.aggregate([
            { $match: { customer_id: { $in: customerIds }, transaction_status: { $ne: 'C' } } },
            {
              $group: {
                _id: '$customer_id',
                totalDeposits: {
                  $sum: { $cond: [{ $eq: ['$transact_type', 'D'] }, { $toDouble: '$transact_amt' }, 0] },
                },
                totalWithdrawals: {
                  $sum: { $cond: [{ $eq: ['$transact_type', 'W'] }, { $toDouble: '$transact_amt' }, 0] },
                },
                txCount: { $sum: 1 },
                lastTxDate: { $max: '$collect_date' },
              },
            },
          ]).allowDiskUse(true)
        : Promise.resolve([]),
    ])

    const indexes = indexCustomerDetails(customerSchemes, latestSchemeBalances, customerTxStats)
    const formattedCustomers = (await Promise.all(customers.map((c) => buildCustomerDirectoryRow(c, indexes))))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    const formattedAgents = bankAgents
      .map((ag) => ({
        _id: String(ag._id),
        name: ag.user_id?.name || 'Field Agent',
        agentCode: ag.user_id?.userID || 'AGT',
        isActive: ag.user_id?.is_active !== false,
      }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

    res.json({
      customers: formattedCustomers,
      counts: customerCounts(bankCountRows),
      agents: formattedAgents,
      availableSchemes: bankSchemes.map((s) => ({
        _id: String(s._id),
        name: s.scheme_name,
        description: s.scheme_description,
        permittedOperation: s.permitted_operation,
      })),
      pagination: {
        page: pg,
        pageSize: limit,
        total: totalFiltered,
        totalPages: Math.ceil(totalFiltered / limit) || 1,
      },
    })
  } catch (error) {
    console.error('listBankCustomers error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load bank customer directory' })
  }
}

export async function approveCustomerEnrollment(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    customer.status = 'A'
    customer.is_approved = true
    customer.approval_status = 'APPROVED'
    customer.approved_by = req.auth.sub
    customer.approved_at = new Date()
    customer.rejection_reason = null
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank authorized and approved onboarding for merchant "${customer.name}" (${customer.shop_name || 'Store'})`,
      changed_field: 'status',
      previous_value: 'P',
      new_value: 'A',
      updated_by: req.auth.sub,
    })

    const enrollmentPayload = {
      customerId: String(customer._id),
      agentId: String(customer.agent_id),
      status: 'A',
      action: 'enrollment_approved',
    }
    emitToAgent(customer.agent_id, 'customer:updated', enrollmentPayload)
    emitToBank(bank._id, 'customer:approval_pending', enrollmentPayload)

    res.json({ message: `Customer "${customer.name}" enrollment has been approved. Account is now active.`, customer })
  } catch (error) {
    console.error('approveCustomerEnrollment error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to approve customer enrollment' })
  }
}

export async function rejectCustomerEnrollment(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Compliance requirements not fulfilled'

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    customer.status = 'R'
    customer.is_approved = false
    customer.approval_status = 'REJECTED'
    customer.rejection_reason = reason
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank rejected enrollment for merchant "${customer.name}": ${reason}`,
      changed_field: 'status',
      previous_value: customer.status,
      new_value: 'R',
      updated_by: req.auth.sub,
    })

    const rejectPayload = {
      customerId: String(customer._id),
      agentId: String(customer.agent_id),
      status: 'R',
      action: 'enrollment_rejected',
    }
    emitToAgent(customer.agent_id, 'customer:updated', rejectPayload)
    emitToBank(bank._id, 'customer:approval_pending', rejectPayload)

    res.json({ message: 'Customer enrollment rejected.', customer })
  } catch (error) {
    console.error('rejectCustomerEnrollment error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject customer enrollment' })
  }
}

export async function approveCustomerUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    if (!customer.pending_update) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No pending updates found for this customer.' })
    }

    const pu = customer.pending_update
    const oldCustomerPhotoUrl = customer.customer_photo_url ?? null
    const oldShopPhotoUrl = customer.shop_photo_url ?? null
    const oldValues = {
      account_no: customer.account_no,
      type: customer.type,
      name: customer.name,
      shop_name: customer.shop_name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
    }

    if (pu.account_no && pu.account_no !== customer.account_no) {
      const acct = await checkAccountNo(pu.account_no, { currentAccountNo: customer.account_no, customerId: customer._id })
      if (acct.error) return res.status(acct.error.status).json({ message: acct.error.message })
      customer.account_no = acct.value
    }
    if (pu.type !== undefined) customer.type = pu.type
    if (pu.name) customer.name = pu.name
    if (pu.shop_name !== undefined) customer.shop_name = pu.shop_name
    if (pu.phone) customer.phone = pu.phone
    if (pu.email !== undefined) customer.email = pu.email
    if (pu.email_verified !== undefined) customer.email_verified = pu.email_verified
    if (pu.email_verified_at !== undefined) customer.email_verified_at = pu.email_verified_at
    if (pu.address !== undefined) customer.address = pu.address
    if (pu.customer_photo_url !== undefined) customer.customer_photo_url = pu.customer_photo_url
    if (pu.shop_photo_url !== undefined) customer.shop_photo_url = pu.shop_photo_url
    if (pu.location?.coordinates?.length === 2) customer.location = pu.location

    // Handle enrolled schemes if requested with individual monthly targets
    if (Array.isArray(pu.enrolledSchemeIds) && pu.enrolledSchemeIds.length > 0) {
      const currentSchemes = await CustomerScheme.find({ customer_id: customer._id })
      const currentSchemeMap = new Map(currentSchemes.map((cs) => [String(cs.scheme_id), cs]))
      const targetSchemeIdSet = new Set(pu.enrolledSchemeIds.map(String))
      const targetsMap = pu.schemeTargets || {}

      for (const targetId of targetSchemeIdSet) {
        const indivTarget = targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))
          ? Number(targetsMap[targetId])
          : 15000

        if (!currentSchemeMap.has(targetId) && mongoose.isValidObjectId(targetId)) {
          await CustomerScheme.create({
            customer_id: customer._id,
            scheme_id: targetId,
            scheme_opening_amount: 0,
            monthly_target: indivTarget,
            remittance_periodicity: 'D',
            audit_trail: {
              created_by: req.auth.sub,
              modified_by: req.auth.sub,
            },
          })
        } else if (currentSchemeMap.has(targetId)) {
          const existingCs = currentSchemeMap.get(targetId)
          if (targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))) {
            existingCs.monthly_target = indivTarget
            if (!existingCs.audit_trail) existingCs.audit_trail = {}
            existingCs.audit_trail.modified_at = new Date()
            existingCs.audit_trail.modified_by = req.auth.sub
            await existingCs.save()
          }
        }
      }

      for (const cs of currentSchemes) {
        const sId = String(cs.scheme_id)
        if (!targetSchemeIdSet.has(sId)) {
          const hasTx = await Transaction.exists({ customer_id: customer._id, scheme_id: sId })
          if (!hasTx) {
            await CustomerScheme.deleteOne({ _id: cs._id })
          }
        }
      }
    }

    customer.pending_update = null
    customer.approval_status = 'APPROVED'
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank authorized and approved profile updates for "${customer.name}"`,
      changed_field: 'pending_update',
      previous_value: oldValues,
      new_value: pu,
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('customer_photo', oldCustomerPhotoUrl, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', oldShopPhotoUrl, customer.shop_photo_url),
    ])

    const updateApprovedPayload = {
      customerId: String(customer._id),
      agentId: String(customer.agent_id),
      action: 'update_approved',
    }
    emitToAgent(customer.agent_id, 'customer:updated', updateApprovedPayload)
    emitToBank(bank._id, 'customer:approval_pending', updateApprovedPayload)

    res.json({ message: 'Customer profile updates approved and committed.', customer })
  } catch (error) {
    if (sendIfDuplicateAccount(error, res)) return
    console.error('approveCustomerUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to approve customer updates' })
  }
}

export async function rejectCustomerUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Requested edits do not match verified KYC records'

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    const rejectedUpdate = customer.pending_update
    customer.pending_update = null
    customer.approval_status = 'APPROVED'
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank rejected profile changes for "${customer.name}": ${reason}`,
      changed_field: 'pending_update',
      previous_value: rejectedUpdate,
      new_value: null,
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('customer_photo', rejectedUpdate?.customer_photo_url, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', rejectedUpdate?.shop_photo_url, customer.shop_photo_url),
    ])

    const updateRejectedPayload = {
      customerId: String(customer._id),
      agentId: String(customer.agent_id),
      action: 'update_rejected',
    }
    emitToAgent(customer.agent_id, 'customer:updated', updateRejectedPayload)
    emitToBank(bank._id, 'customer:approval_pending', updateRejectedPayload)

    res.json({ message: 'Customer changes rejected.', customer })
  } catch (error) {
    console.error('rejectCustomerUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject customer updates' })
  }
}

export async function updateBankCustomer(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    const { accountNo, category, name, shopName, phone, email, emailVerificationToken, address, enrolledSchemeIds, schemeTargets, agentId, latitude, longitude, customerPhotoUrl, shopPhotoUrl } = req.body ?? {}
    if (!isPhotoKeyOrEmpty('customer_photo', customerPhotoUrl) || !isPhotoKeyOrEmpty('shop_photo', shopPhotoUrl)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Photos must be uploaded images.' })
    }

    let nextAccountNo = customer.account_no
    if (accountNo !== undefined) {
      const acct = await checkAccountNo(accountNo, { currentAccountNo: customer.account_no, customerId: customer._id })
      if (acct.error) return res.status(acct.error.status).json({ message: acct.error.message })
      nextAccountNo = acct.value
    }

    const toFiniteNumber = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN)
    const hasLat = latitude !== undefined && latitude !== null && String(latitude).trim() !== ''
    const hasLng = longitude !== undefined && longitude !== null && String(longitude).trim() !== ''
    let nextLocation
    if (hasLat || hasLng) {
      const lat = toFiniteNumber(latitude)
      const lng = toFiniteNumber(longitude)
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS latitude is required.' })
      }
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS longitude is required.' })
      }
      nextLocation = { type: 'Point', coordinates: [lng, lat] }
    }

    const previousEmail = normalizeEmail(customer.email)
    const nextEmail = email !== undefined ? normalizeEmail(email) : previousEmail
    if (nextEmail && !isValidEmail(nextEmail)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
    const emailChanged = email !== undefined && nextEmail !== previousEmail
    if (
      emailChanged &&
      nextEmail &&
      !verifyEmailVerificationToken(emailVerificationToken, {
        email: nextEmail,
        purpose: 'customer_email_change',
        requestedBy: req.auth.sub,
      })
    ) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Please verify the new email address with OTP before saving.',
      })
    }

    const oldDetails = {
      account_no: customer.account_no,
      type: customer.type,
      name: customer.name,
      shop_name: customer.shop_name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      agent_id: String(customer.agent_id),
      customer_photo_url: customer.customer_photo_url ?? null,
      shop_photo_url: customer.shop_photo_url ?? null,
    }

    if (accountNo !== undefined) customer.account_no = nextAccountNo
    if (typeof category === 'string' && category.trim()) customer.type = category.trim()
    if (name && name.trim()) customer.name = name.trim()
    if (shopName !== undefined) customer.shop_name = shopName.trim()
    if (phone && phone.trim()) customer.phone = phone.trim()
    if (email !== undefined) {
      customer.email = nextEmail
      if (emailChanged) {
        customer.email_verified = Boolean(nextEmail)
        customer.email_verified_at = nextEmail ? new Date() : null
      }
    }
    if (address !== undefined) customer.address = address.trim()
    if (customerPhotoUrl !== undefined) customer.customer_photo_url = customerPhotoUrl || null
    if (shopPhotoUrl !== undefined) customer.shop_photo_url = shopPhotoUrl || null
    if (nextLocation) customer.location = nextLocation

    // Agent Reallocation if agentId is passed
    if (agentId && mongoose.isValidObjectId(agentId) && String(agentId) !== String(customer.agent_id)) {
      const targetAgent = await Agent.findOne({ _id: agentId, bank_id: bank._id }).lean()
      if (targetAgent) {
        customer.agent_id = targetAgent._id
      }
    }

    // Sync Customer Schemes with individual monthly targets
    if (Array.isArray(enrolledSchemeIds) && enrolledSchemeIds.length > 0) {
      const currentSchemes = await CustomerScheme.find({ customer_id: customer._id })
      const currentSchemeMap = new Map(currentSchemes.map((cs) => [String(cs.scheme_id), cs]))
      const targetSchemeIdSet = new Set(enrolledSchemeIds.map(String))
      const targetsMap = schemeTargets || {}

      for (const targetId of targetSchemeIdSet) {
        const indivTarget = targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))
          ? Number(targetsMap[targetId])
          : 15000

        if (!currentSchemeMap.has(targetId) && mongoose.isValidObjectId(targetId)) {
          await CustomerScheme.create({
            customer_id: customer._id,
            scheme_id: targetId,
            scheme_opening_amount: 0,
            monthly_target: indivTarget,
            remittance_periodicity: 'D',
            audit_trail: {
              created_by: req.auth.sub,
              modified_by: req.auth.sub,
            },
          })
        } else if (currentSchemeMap.has(targetId)) {
          const existingCs = currentSchemeMap.get(targetId)
          if (targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))) {
            existingCs.monthly_target = indivTarget
            if (!existingCs.audit_trail) existingCs.audit_trail = {}
            existingCs.audit_trail.modified_at = new Date()
            existingCs.audit_trail.modified_by = req.auth.sub
            await existingCs.save()
          }
        }
      }

      for (const cs of currentSchemes) {
        const sId = String(cs.scheme_id)
        if (!targetSchemeIdSet.has(sId)) {
          const hasTx = await Transaction.exists({ customer_id: customer._id, scheme_id: sId })
          if (!hasTx) {
            await CustomerScheme.deleteOne({ _id: cs._id })
          }
        }
      }
    }

    const pendingBeforeDirect = customer.pending_update
    // Direct bank update automatically resolves any pending agent update
    customer.pending_update = null
    customer.approval_status = 'APPROVED'
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank administrator updated master profile for "${customer.name}" (${customer.shop_name})`,
      changed_field: 'master_profile',
      previous_value: oldDetails,
      new_value: {
        name: customer.name,
        shop_name: customer.shop_name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        agent_id: String(customer.agent_id),
        customer_photo_url: customer.customer_photo_url ?? null,
        shop_photo_url: customer.shop_photo_url ?? null,
        enrolledSchemeIds,
      },
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('customer_photo', oldDetails.customer_photo_url, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', oldDetails.shop_photo_url, customer.shop_photo_url),
      deletePhotoIfReplaced('customer_photo', pendingBeforeDirect?.customer_photo_url, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', pendingBeforeDirect?.shop_photo_url, customer.shop_photo_url),
    ])

    res.json({ message: 'Customer details updated successfully.', customer })
  } catch (error) {
    if (sendIfDuplicateAccount(error, res)) return
    console.error('updateBankCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to update customer details' })
  }
}

export async function setBankCustomerStatus(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const { status, reason } = req.body ?? {}
    if (!['A', 'I'].includes(status)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: "Status must be 'A' (Active) or 'I' (Inactive)" })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    const prevStatus = customer.status || 'A'
    customer.status = status
    if (status === 'I') {
      customer.deactivation_reason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Deactivated by bank administrator'
    } else {
      customer.deactivation_reason = null
      customer.is_approved = true
    }
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    const actionText = status === 'I' ? 'deactivated' : 'reactivated'
    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank ${actionText} customer "${customer.name}" (${customer.shop_name}): ${reason || 'Administrative action'}`,
      changed_field: 'status',
      previous_value: prevStatus,
      new_value: status,
      updated_by: req.auth.sub,
    })

    res.json({ message: `Customer has been ${actionText}.`, customer })
  } catch (error) {
    console.error('setBankCustomerStatus error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to update customer status' })
  }
}

export async function reallocateSingleCustomer(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const { targetAgentId, reason } = req.body ?? {}

    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(targetAgentId)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid customer ID and target agent ID are required' })
    }

    const [customer, targetAgent] = await Promise.all([
      Customer.findOne({ _id: id, bank_id: bank._id }).populate({ path: 'agent_id', populate: { path: 'user_id', select: 'name userID' } }),
      Agent.findOne({ _id: targetAgentId, bank_id: bank._id }).populate('user_id', 'name userID is_active status').lean(),
    ])

    if (!customer) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found in your bank' })
    if (!targetAgent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Target agent not found in your bank' })

    const previousAgentName = customer.agent_id?.user_id?.name || 'Previous Agent'
    const targetAgentName = targetAgent.user_id?.name || 'Target Agent'

    const previousAgentId = customer.agent_id?._id || customer.agent_id
    customer.agent_id = targetAgent._id
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Customer "${customer.name}" reallocated from ${previousAgentName} to ${targetAgentName}. Reason: ${reason || 'Route rebalance'}`,
      changed_field: 'agent_id',
      previous_value: String(customer.agent_id?._id || ''),
      new_value: String(targetAgent._id),
      updated_by: req.auth.sub,
    })

    const reallocPayload = {
      customerId: String(customer._id),
      previousAgentId: String(previousAgentId || ''),
      agentId: String(targetAgent._id),
      action: 'reallocated',
    }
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
  } catch (error) {
    console.error('reallocateSingleCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reallocate customer' })
  }
}
