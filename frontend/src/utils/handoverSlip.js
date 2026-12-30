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
