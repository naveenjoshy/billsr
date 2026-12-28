import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Handover } from '../models/Handover.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { sendIfLockBusy, withTxLock } from '../utils/txLock.js'
import { emitToBank } from '../realtime/socket.js'
import { istDayEnd, istDayKey, istDayStart } from '../utils/istDay.js'

const HANDOVER_HISTORY_LIMIT = 20

/**
 * Transactions not yet covered by a confirmed handover and collected on or before `to`.
 * Legacy rows created before handover_status existed have no field, so match "not handed_over".
 */
async function findPendingHandoverTransactions(agentId, to, session = null, transactionStatus = { $ne: 'C' }) {
  return Transaction.find({
    agent_id: agentId,
    transaction_status: transactionStatus,
    handover_status: { $ne: 'handed_over' },
    collect_date: { $lte: to },
  })
    .session(session)
    .select('transact_type transact_mode transact_amt collect_date')
    .lean()
}

function toIstDay(dateValue) {
  return Number.isNaN(new Date(dateValue).getTime()) ? null : istDayKey(dateValue)
}

/** Sums D/W amounts by mode into handover totals and daily cash-in-hand breakdown. */
export function summarizeHandoverTransactions(txRows) {
  let collectedCash = 0, collectedTransfer = 0
  let payoutCash = 0, payoutTransfer = 0
  const byDay = new Map()

  for (const tx of txRows) {
    const amt = Number(tx.transact_amt)
    const dayKey = tx.transact_mode === 'C' ? toIstDay(tx.collect_date) : null
    if (dayKey && !byDay.has(dayKey)) {
      byDay.set(dayKey, { date: dayKey, collectedCash: 0, payoutCash: 0 })
    }

    if (tx.transact_type === 'D') {
      if (tx.transact_mode === 'C') {
        collectedCash += amt
        if (dayKey) byDay.get(dayKey).collectedCash += amt
      } else {
        collectedTransfer += amt
      }
    } else if (tx.transact_type === 'W') {
      if (tx.transact_mode === 'C') {
        payoutCash += amt
        if (dayKey) byDay.get(dayKey).payoutCash += amt
      } else {
        payoutTransfer += amt
      }
    }
  }

  const dailyBreakdown = Array.from(byDay.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => ({
      date: entry.date,
      collectedCash: entry.collectedCash,
      payoutCash: entry.payoutCash,
      cashInHand: entry.collectedCash - entry.payoutCash,
    }))

  return {
    transactionCount: txRows.length,
    collected: { cash: collectedCash, transfer: collectedTransfer, total: collectedCash + collectedTransfer },
    payouts: { cash: payoutCash, transfer: payoutTransfer, total: payoutCash + payoutTransfer },
    cashInHand: Math.max(collectedCash - payoutCash, 0),
    dailyBreakdown,
  }
}

/**
 * Confirmed handovers whose window overlaps [from, to]. The exact same toDate is excluded
 * so repeat confirms stay idempotent.
 */
async function findOverlappingHandovers(agentId, from, to, session = null) {
  return Handover.find({
    agent_id: agentId,
    from_date: { $lte: to },
    to_date: { $gte: from, $ne: to },
  })
    .session(session)
    .select('from_date to_date')
    .sort({ to_date: 1 })
    .lean()
}

/**
 * GET /api/agent/handover/summary?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD
 * Returns aggregated transaction totals for the requested date window plus
 * the agent's last handover date (for default date population on the client).
 */
export async function getHandoverSummary(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { fromDate, toDate } = req.query
    if (!fromDate || !toDate) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'fromDate and toDate are required (YYYY-MM-DD).' })
    }

    // Parse inclusive date range (India day boundaries, matching getAgentLedger)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid date format (expected YYYY-MM-DD).' })
    }
    const from = istDayStart(fromDate)
    const to = istDayEnd(toDate)
    if (isNaN(from.getTime()) || isNaN(to.getTime()) || from > to) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid date range.' })
    }

    const [user, bank, pendingRows, overlaps, history] = await Promise.all([
      User.findById(req.auth.sub).select('name userID').lean(),
      Bank.findById(agent.bank_id).select('bank_name').lean(),
      findPendingHandoverTransactions(agent._id, to),
      findOverlappingHandovers(agent._id, from, to),
      Handover.find({ agent_id: agent._id })
        .sort({ to_date: -1 })
        .limit(HANDOVER_HISTORY_LIMIT)
        .select('from_date to_date collected payouts cash_in_hand transaction_count confirmed_at')
        .lean(),
    ])

    return res.status(HTTP_STATUS.OK).json({
      fromDate,
      toDate,
      lastHandoverDate: agent.last_handover_date ?? null,
      agentName: user?.name ?? null,
      agentCode: user?.userID ?? '',
      bankName: bank?.bank_name ?? '',
      ...summarizeHandoverTransactions(pendingRows),
      // Un-handed-over cash can always be handed over; overlap only blocks an empty window.
      overlaps: pendingRows.length > 0 ? [] : overlaps,
      history,
    })
  } catch (error) {
    console.error('getHandoverSummary error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to generate handover summary.' })
  }
}

/**
 * POST /api/agent/handover/confirm  { fromDate, toDate } (YYYY-MM-DD)
 * Stores an immutable snapshot of the window's totals as a Handover record and
 * sets agent.last_handover_date to toDate. Repeat confirms for the same toDate
 * return the existing record instead of creating a duplicate.
 */
export async function confirmHandover(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub })
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { fromDate, toDate } = req.body
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(toDate ?? '')) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid fromDate and toDate (YYYY-MM-DD) are required.' })
    }

    const from = istDayStart(fromDate)
    const toDayStart = istDayStart(toDate)
    const handoverDate = istDayEnd(toDate)
    if (isNaN(from.getTime()) || isNaN(handoverDate.getTime()) || from > handoverDate) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid date range.' })
    }

    // Serialize confirms per agent so overlap check and snapshot+marking run as one unit.
    const result = await withTxLock(`handover_${agent._id}`, async (session) => {
      // A cancellation awaiting bank decision could still change the cash total, so block the handover until resolved.
      const pendingCancel = await findPendingHandoverTransactions(agent._id, handoverDate, session, 'P')
      if (pendingCancel.length > 0) return { pendingCancellation: pendingCancel.length }

      const existing = await Handover.findOne({
        agent_id: agent._id,
        $or: [
          { requested_to_date: { $gte: toDayStart, $lte: handoverDate } },
          { requested_to_date: { $exists: false }, to_date: { $gte: toDayStart, $lte: handoverDate } },
        ],
      }).session(session).lean()
      if (existing) {
        // Re-run marking and agent pointer update idempotently in case a prior request crashed mid-confirm.
        await Transaction.updateMany(
          {
            agent_id: agent._id,
            transaction_status: { $ne: 'C' },
            handover_status: { $ne: 'handed_over' },
            collect_date: { $lte: existing.to_date },
            ...(existing.confirmed_at ? { created_at: { $lte: existing.confirmed_at } } : {}),
          },
          { $set: { handover_status: 'handed_over', handover_id: existing._id } },
          { session },
        )
        const confirmedToDate = existing.requested_to_date || existing.to_date
        if (!agent.last_handover_date || new Date(agent.last_handover_date) < new Date(confirmedToDate)) {
          agent.last_handover_date = confirmedToDate
          agent.audit_trail.modified_at = new Date()
          agent.audit_trail.modified_by = req.auth.sub
          agent.$session(session)
          await agent.save()
        }
        // Cash collected after the earlier confirm still needs its own handover.
        if ((await findPendingHandoverTransactions(agent._id, handoverDate, session)).length === 0) {
          return { handover: existing, created: false }
        }
      }

      // Snapshot all unmarked rows up to handoverDate, then record the actual min/max dates covered.
      const rows = await findPendingHandoverTransactions(agent._id, handoverDate, session)
      let minTime = Infinity
      let maxTime = -Infinity
      for (const r of rows) {
        const t = new Date(r.collect_date).getTime()
        if (t < minTime) minTime = t
        if (t > maxTime) maxTime = t
      }
      const actualFrom = rows.length > 0 ? new Date(minTime) : from
      const actualTo = rows.length > 0 ? new Date(maxTime) : handoverDate

      // Pending cash is never inside an earlier handover, so overlap only blocks an empty window.
      if (rows.length === 0) {
        const overlaps = await findOverlappingHandovers(agent._id, actualFrom, actualTo, session)
        if (overlaps.length > 0) return { overlaps }
      }

      const totals = summarizeHandoverTransactions(rows)
      const now = new Date()

      // Unique {agent_id, to_date} index rejects a duplicate; the caller maps that to the existing record.
      const [handover] = await Handover.create([{
        agent_id: agent._id,
        bank_id: agent.bank_id,
        from_date: actualFrom,
        to_date: actualTo,
        requested_to_date: handoverDate,
        collected: totals.collected,
        payouts: totals.payouts,
        cash_in_hand: totals.cashInHand,
        transaction_count: totals.transactionCount,
        confirmed_by: req.auth.sub,
        confirmed_at: now,
      }], { session })
      await AuditLog.create([{
        bank_id: agent.bank_id,
        collection_name: 'handovers',
        document_id: handover._id,
        description: `Cash handover confirmed for agent ${agent.user_id} (${totals.transactionCount} entries, cash in hand ${totals.cashInHand})`,
        changed_field: 'handover',
        new_value: { from_date: actualFrom, to_date: actualTo, collected: totals.collected, payouts: totals.payouts, cash_in_hand: totals.cashInHand, transaction_count: totals.transactionCount },
        updated_by: req.auth.sub,
      }], { session })

      await Transaction.updateMany(
        { _id: { $in: rows.map((r) => r._id) }, handover_status: { $ne: 'handed_over' } },
        { $set: { handover_status: 'handed_over', handover_id: handover._id } },
        { session },
      )

      agent.last_handover_date = handoverDate
      agent.audit_trail.modified_at = now
      agent.audit_trail.modified_by = req.auth.sub
      agent.$session(session)
      await agent.save()

      return {
        handover: {
          _id: String(handover._id),
          from_date: handover.from_date,
          to_date: handover.to_date,
          requested_to_date: handover.requested_to_date,
          collected: handover.collected,
          payouts: handover.payouts,
          cash_in_hand: handover.cash_in_hand,
          transaction_count: handover.transaction_count,
          confirmed_at: handover.confirmed_at,
        },
        created: true,
      }
    })

    if (result.pendingCancellation) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: `Handover cannot be requested while ${result.pendingCancellation} transaction(s) are pending cancellation approval from the bank.`,
      })
    }

    if (result.overlaps) {
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: 'This date range overlaps an existing handover.',
        overlaps: result.overlaps,
      })
    }

    if (result.created) {
      emitToBank(agent.bank_id, 'handover:submitted', {
        handoverId: result.handover._id,
        agentId: String(agent._id),
      })
    }

    return res.status(HTTP_STATUS.OK).json({
      message: result.created ? 'Handover confirmed.' : 'Handover already confirmed.',
      lastHandoverDate: result.handover?.requested_to_date ?? result.handover?.to_date ?? handoverDate,
      handover: result.handover,
    })
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('confirmHandover error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to confirm handover.' })
  }
}
