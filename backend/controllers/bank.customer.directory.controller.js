import mongoose from 'mongoose'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { toLatLng } from '../utils/geo.js'
import { getPhotoUrl } from '../utils/s3.js'
import { escapeRegex } from '../utils/regex.js'
import { DEFAULT_MONTHLY_TARGET, effectiveStatus, findOwnBank } from './bank.common.js'
import { zeroPastCycles } from '../utils/schemeOpening.js'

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
// Same rule as effectiveStatus in bank.common.js; tests/effectiveStatusParity.test.js keeps the two in step.
export const EFF_STATUS = { $ifNull: ['$status', { $cond: [{ $ne: ['$is_approved', false] }, 'A', 'P'] }] }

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
    // $and, so the search does not replace the $or of a pending-approval filter.
    filter.$and = [{ $or: [{ name: regex }, { shop_name: regex }, { phone: regex }, { email: regex }] }]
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
      const mTarget = cs.monthly_target != null ? Number(cs.monthly_target) : DEFAULT_MONTHLY_TARGET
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
  const effStatus = effectiveStatus(c)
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
    isApproved: effStatus === 'A',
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
                last_date: { $first: '$collect_date' },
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

    const indexes = indexCustomerDetails(customerSchemes, await zeroPastCycles(latestSchemeBalances, 'new_balance'), customerTxStats)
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
