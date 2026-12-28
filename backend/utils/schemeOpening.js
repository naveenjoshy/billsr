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
 * Opening balance for a customer's report period.
 * Inside one month, a monthly-reset scheme opens at 0 on the 1st and carries only this month's entries.
 * Across months, or for schemes without the reset, it is the true balance carried in from earlier entries.
 */
export async function computeReportOpening({ customerId, schemeFilter, start, end }) {
  const [custSchemes, priorTxs] = await Promise.all([
    CustomerScheme.find({ customer_id: customerId, ...schemeFilter }).lean(),
    Transaction.find({
      customer_id: customerId,
      collect_date: { $lt: start },
      transaction_status: { $ne: 'C' },
      ...schemeFilter,
    })
      .sort({ collect_date: 1, _id: 1 })
      .select('scheme_id transact_type transact_amt collect_date balance_snapshot')
      .lean(),
  ])

  const schemeIds = [
    ...new Set([...custSchemes.map((cs) => String(cs.scheme_id)), ...priorTxs.map((t) => String(t.scheme_id))]),
  ]
  const schemes = await Scheme.find({ _id: { $in: schemeIds } }).select('reset_opening_monthly').lean()
  const resets = new Set(schemes.filter((s) => s.reset_opening_monthly).map((s) => String(s._id)))
  const sameMonth = monthKey(start) === monthKey(end)

  let opening = 0
  for (const sid of schemeIds) {
    const base = Number(custSchemes.find((cs) => String(cs.scheme_id) === sid)?.scheme_opening_amount) || 0
    const txs = priorTxs.filter((t) => String(t.scheme_id) === sid)
    if (resets.has(sid)) {
      opening += sameMonth
        ? replayBalance(txs.filter((t) => monthKey(t.collect_date) === monthKey(start)), 0)
        : replayBalance(txs, base)
    } else {
      const last = txs[txs.length - 1]
      opening += last?.balance_snapshot?.new_balance != null ? Number(last.balance_snapshot.new_balance) : base
    }
  }
  return roundMoney(opening)
}
