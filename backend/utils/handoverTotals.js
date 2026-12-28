import { istDayKey } from './istDay.js'
import { roundMoney } from './schemeOpening.js'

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
        collectedCash = roundMoney(collectedCash + amt)
        if (dayKey) byDay.get(dayKey).collectedCash = roundMoney(byDay.get(dayKey).collectedCash + amt)
      } else {
        collectedTransfer = roundMoney(collectedTransfer + amt)
      }
    } else if (tx.transact_type === 'W') {
      if (tx.transact_mode === 'C') {
        payoutCash = roundMoney(payoutCash + amt)
        if (dayKey) byDay.get(dayKey).payoutCash = roundMoney(byDay.get(dayKey).payoutCash + amt)
      } else {
        payoutTransfer = roundMoney(payoutTransfer + amt)
      }
    }
  }

  const dailyBreakdown = Array.from(byDay.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => ({
      date: entry.date,
      collectedCash: entry.collectedCash,
      payoutCash: entry.payoutCash,
      cashInHand: roundMoney(entry.collectedCash - entry.payoutCash),
    }))

  return {
    transactionCount: txRows.length,
    collected: { cash: collectedCash, transfer: collectedTransfer, total: roundMoney(collectedCash + collectedTransfer) },
    payouts: { cash: payoutCash, transfer: payoutTransfer, total: roundMoney(payoutCash + payoutTransfer) },
    cashInHand: roundMoney(Math.max(collectedCash - payoutCash, 0)),
    dailyBreakdown,
  }
}
