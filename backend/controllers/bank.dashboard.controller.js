import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { Handover } from '../models/Handover.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { getPhotoUrl } from '../utils/s3.js'
import { RISK_THRESHOLD, findOwnBank, licenseState, netCashByAgent, num, parseDateBounds } from './bank.common.js'
import { emitToAgent } from '../realtime/socket.js'

// Signed cash an agent still holds: cash deposits minus withdrawals within the holding window.
async function agentHoldings(bankId) {
  const agents = await Agent.find({ bank_id: bankId }).populate('user_id', 'userID name').lean()
  const netByAgent = await netCashByAgent(bankId, agents)

  return Promise.all(
    agents.map(async (agent) => {
      const limit = num(agent.cash_holding_limit)
      const held = Math.max(netByAgent.get(String(agent._id))?.rawHeld ?? 0, 0)
      return {
        _id: String(agent._id),
        agentCode: agent.user_id?.userID ?? String(agent._id).slice(-6).toUpperCase(),
        name: agent.user_id?.name ?? 'Unknown agent',
        photoUrl: await getPhotoUrl('agent_photo', agent.agent_photo_url),
        holdingDays: agent.cash_holding_days,
        held,
        limit,
        ratio: limit > 0 ? held / limit : 0,
      }
    }),
  )
}

// Every handover still waiting for the bank, however old, plus the latest 50 verified ones.
// shortcut: the waiting ones are not paged; page them if a bank leaves hundreds unverified.
async function handoversToShow(bankId) {
  const find = (filter) => Handover.find({ bank_id: bankId, ...filter })
    .sort({ confirmed_at: -1, to_date: -1 })
    .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'userID name' } })
    .lean()
  const [waiting, verified] = await Promise.all([
    find({ bank_verified: { $ne: true } }),
    find({ bank_verified: true }).limit(50),
  ])
  return [...waiting, ...verified].sort((a, b) => new Date(b.confirmed_at) - new Date(a.confirmed_at))
}

export async function getDashboard(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { startOfDay, endOfDay } = parseDateBounds(req.query.date)

    const [today, todayModes, pending, holdings, owner, recentHandovers] = await Promise.all([
      Transaction.aggregate([
        {
          $match: {
            bank_id: bank._id,
            collect_date: { $gte: startOfDay, $lte: endOfDay },
            transaction_status: { $ne: 'C' },
          },
        },
        {
          $group: {
            _id: '$transact_type',
            total: { $sum: { $toDouble: '$transact_amt' } },
            count: { $sum: 1 },
            agents: { $addToSet: '$agent_id' },
          },
        },
      ]),
      Transaction.aggregate([
        {
          $match: {
            bank_id: bank._id,
            collect_date: { $gte: startOfDay, $lte: endOfDay },
            transaction_status: { $ne: 'C' },
          },
        },
        {
          $group: {
            _id: '$transact_mode',
            totalDeposits: {
              $sum: {
                $cond: [{ $eq: ['$transact_type', 'D'] }, { $toDouble: '$transact_amt' }, 0],
              },
            },
            totalWithdrawals: {
              $sum: {
                $cond: [{ $eq: ['$transact_type', 'W'] }, { $toDouble: '$transact_amt' }, 0],
              },
            },
            count: { $sum: 1 },
          },
        },
      ]),
      Transaction.aggregate([
        {
          $match: {
            bank_id: bank._id,
            transaction_status: 'P',
            collect_date: { $gte: startOfDay, $lte: endOfDay },
          },
        },
        { $group: { _id: null, total: { $sum: { $toDouble: '$transact_amt' } }, count: { $sum: 1 } } },
      ]),
      agentHoldings(bank._id),
      User.findById(req.auth.sub).select('name').lean(),
      handoversToShow(bank._id),
    ])

    const byType = Object.fromEntries(today.map((row) => [row._id, row]))
    const deposits = byType.D?.total ?? 0
    const withdrawals = byType.W?.total ?? 0
    const activeToday = new Set(today.flatMap((row) => row.agents.map(String)))
    const overLimit = holdings.filter((agent) => agent.limit > 0 && agent.held > agent.limit)
    const { daysLeft, status } = licenseState(bank)

    const byMode = Object.fromEntries(todayModes.map((row) => [row._id, row]))
    const cashDeposits = byMode.C?.totalDeposits ?? 0
    const cashWithdrawals = byMode.C?.totalWithdrawals ?? 0
    const transferDeposits = byMode.T?.totalDeposits ?? 0
    const transferWithdrawals = byMode.T?.totalWithdrawals ?? 0

    res.json({
      user: { name: owner?.name ?? '', designation: bank.designation ?? null },
      bank: {
        name: bank.bank_name,
        licenseExpiry: bank.license_expiry,
        graceEnd: bank.compliance_status?.grace_period_end ?? null,
        daysLeft,
        status,
      },
      kpis: {
        netCollections: deposits - withdrawals,
        deposits,
        withdrawals,
        transactionCount: (byType.D?.count ?? 0) + (byType.W?.count ?? 0),
        cashMode: {
          net: cashDeposits - cashWithdrawals,
          deposits: cashDeposits,
          withdrawals: cashWithdrawals,
          count: byMode.C?.count ?? 0,
        },
        transferMode: {
          net: transferDeposits - transferWithdrawals,
          deposits: transferDeposits,
          withdrawals: transferWithdrawals,
          count: byMode.T?.count ?? 0,
        },
        totalAgents: holdings.length,
        agentsOnDuty: activeToday.size,
        cashInField: holdings.reduce((sum, agent) => sum + agent.held, 0),
        overLimitCount: overLimit.length,
        maxLimit: Math.max(0, ...holdings.map((agent) => agent.limit)),
        pendingCount: pending[0]?.count ?? 0,
        pendingAmount: pending[0]?.total ?? 0,
      },
      risk: holdings
        .filter((agent) => agent.ratio >= RISK_THRESHOLD)
        .sort((a, b) => b.ratio - a.ratio)
        .slice(0, 5),
      handovers: recentHandovers.map((h) => ({
        _id: String(h._id),
        agentName: h.agent_id?.user_id?.name ?? 'Unknown agent',
        agentCode: h.agent_id?.user_id?.userID ?? '',
        fromDate: h.from_date,
        toDate: h.to_date,
        collectedCash: num(h.collected?.cash),
        payoutCash: num(h.payouts?.cash),
        cashInHand: num(h.cash_in_hand),
        transactionCount: h.transaction_count ?? 0,
        confirmedAt: h.confirmed_at,
        bankVerified: Boolean(h.bank_verified),
        bankVerifiedAt: h.bank_verified_at || null,
        bankComment: h.bank_comment || '',
      })),
    })
  } catch (error) {
    console.error('Bank dashboard error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.DASHBOARD_ERROR })
  }
}

export async function verifyHandover(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid handover ID.' })
    }

    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 500) : ''

    const handover = await Handover.findOne({ _id: id, bank_id: bank._id })
    if (!handover) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Handover record not found.' })
    }

    const previousState = {
      bank_verified: Boolean(handover.bank_verified),
      bank_comment: handover.bank_comment || '',
    }

    // Only a handover that is not verified yet matches, so a second verify cannot overwrite the first.
    const verifiedAt = new Date()
    let matched = false
    await withAuditTransaction(async (session) => {
      const result = await Handover.updateOne(
        { _id: handover._id, bank_verified: { $ne: true } },
        { $set: { bank_verified: true, bank_verified_by: req.auth.sub, bank_verified_at: verifiedAt, bank_comment: comment } },
        { session },
      )
      if (result.matchedCount === 0) return
      matched = true
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'handovers',
        document_id: handover._id,
        description: comment
          ? `Bank verified cash handover with comment: "${comment}"`
          : 'Bank verified cash handover',
        changed_field: 'bank_verified',
        previous_value: previousState,
        new_value: {
          bank_verified: true,
          bank_comment: comment,
        },
        updated_by: req.auth.sub,
      }], { session })
    })
    if (!matched) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: 'This handover is already verified.' })
    }

    emitToAgent(handover.agent_id, 'handover:verified', {
      handoverId: String(handover._id),
      bankVerified: true,
    })

    res.json({
      message: 'Handover verified and approved.',
      handover: {
        _id: String(handover._id),
        bankVerified: true,
        bankVerifiedAt: verifiedAt,
        bankComment: comment,
      },
    })
  } catch (error) {
    console.error('verifyHandover error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      message: 'Unable to verify handover.',
    })
  }
}
