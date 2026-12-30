// Confirms a handover and returns what to print: the totals the server saved, not the ones shown before.
// The summary is read first, after any offline upload, for the day-by-day lines.
export async function confirmForSlip(fromDate, toDate, { getSummary, confirm }) {
  const fresh = await getSummary(fromDate, toDate)
  const { handover } = await confirm(fromDate, toDate)
  return {
    ...fresh,
    collected: handover.collected,
    payouts: handover.payouts,
    cashInHand: handover.cash_in_hand,
    transactionCount: handover.transaction_count,
  }
}

// A report belongs to the dates it was made for. After a date changes it must be made again.
export const forDates = (summary, fromDate, toDate) =>
  summary?.fromDate === fromDate && summary?.toDate === toDate ? summary : null

// An agent whose customers were all moved away must still be able to hand over the cash they hold.
export const canHandover = (hasCustomers, held) => hasCustomers || Number(held) > 0
