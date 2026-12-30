import mongoose from 'mongoose'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { istDayKey } from './istDay.js'

// Rounds the scaled value to 15 significant digits first, so half-paise values such as 1.005 or 9999999.995 round up.
// Rounds to paisa, halves away from zero on both signs (Math.round alone rounds -2.345 to -2.34).
export const roundMoney = (value) => {
  const cents = Math.round(Math.abs(Number((Number(value) * 100).toPrecision(15))))
  return (Number(value) < 0 ? -cents : cents) / 100 || 0 // || 0 turns -0 into 0
}

/** Month an entry belongs to, in India time, e.g. "2026-12". */
const monthKey = (date) => istDayKey(date).slice(0, 7)

/** A monthly-reset scheme starts a new cycle when the entry falls in a later month than the previous one. */
export const startsNewCycle = (prevDate, nextDate, resetMonthly) =>
  Boolean(resetMonthly && prevDate && monthKey(prevDate) !== monthKey(nextDate))

/** Balance after one entry: a deposit (D) adds, a withdrawal (W) subtracts and never goes below 0. */
export const applyEntry = (bal, t) => {
  const amt = roundMoney(t.transact_amt)
  return t.transact_type === 'D' ? roundMoney(bal + amt) : Math.max(roundMoney(bal - amt), 0)
}

/** Applies deposits (D) and withdrawals (W) in order, starting from `opening`. */
export const replayBalance = (txs, opening) => txs.reduce(applyEntry, roundMoney(opening))

/**
 * For the balance lists: `rows` are each customer and scheme's newest entry ({ _id: { scheme_id }, last_date, [field] }).
 * A monthly-reset scheme whose newest entry is from an earlier month now stands at 0.
 */
export async function zeroPastCycles(rows, field, now = new Date()) {
  const stale = rows.filter((r) => r.last_date && monthKey(r.last_date) !== monthKey(now))
  if (stale.length === 0) return rows
  const schemes = await Scheme.find({ _id: { $in: stale.map((r) => r._id.scheme_id) }, reset_opening_monthly: true }).select('_id').lean()
  const resets = new Set(schemes.map((s) => String(s._id)))
  return rows.map((r) => (startsNewCycle(r.last_date, now, resets.has(String(r._id.scheme_id))) ? { ...r, [field]: 0 } : r))
}

/** Total across schemes on a date. A monthly-reset scheme counts 0 once its month has passed. */
export const balanceOn = (schemeStates, date) => roundMoney(
  [...schemeStates.values()].reduce((sum, s) => sum + (startsNewCycle(s.lastDate, date, s.reset) ? 0 : s.balance), 0),
)

/**
 * Each scheme's balance just before `start`, the same way the next entry would be posted:
 * the newest earlier entry's balance, or the enrolment opening amount when there is none.
 */
export async function loadSchemeStates({ customerId, schemeFilter, start }) {
  // Aggregation does not cast ids the way find() does, and they may arrive as strings.
  const oid = (id) => new mongoose.Types.ObjectId(String(id))
  const [custSchemes, priorTxs] = await Promise.all([
    CustomerScheme.find({ customer_id: customerId, ...schemeFilter }).lean(),
    // Only the newest earlier entry of each scheme comes back, however long the history is.
    Transaction.aggregate([
      {
        $match: {
          customer_id: oid(customerId),
          collect_date: { $lt: start },
          transaction_status: { $ne: 'C' },
          ...(schemeFilter?.scheme_id && { scheme_id: oid(schemeFilter.scheme_id) }),
        },
      },
      { $sort: { scheme_id: 1, collect_date: -1, _id: -1 } },
      { $group: { _id: '$scheme_id', collect_date: { $first: '$collect_date' }, balance_snapshot: { $first: '$balance_snapshot' } } },
      { $project: { _id: 0, scheme_id: '$_id', collect_date: 1, balance_snapshot: 1 } },
    ]),
  ])

  const schemeIds = [
    ...new Set([...custSchemes.map((cs) => String(cs.scheme_id)), ...priorTxs.map((t) => String(t.scheme_id))]),
  ]
  const schemes = await Scheme.find({ _id: { $in: schemeIds } }).select('reset_opening_monthly').lean()
  const resets = new Set(schemes.filter((s) => s.reset_opening_monthly).map((s) => String(s._id)))

  return new Map(schemeIds.map((sid) => {
    const base = Number(custSchemes.find((cs) => String(cs.scheme_id) === sid)?.scheme_opening_amount) || 0
    const last = priorTxs.find((t) => String(t.scheme_id) === sid)
    const balance = last?.balance_snapshot?.new_balance != null ? Number(last.balance_snapshot.new_balance) : base
    return [sid, { balance, lastDate: last?.collect_date, reset: resets.has(sid) }]
  }))
}
