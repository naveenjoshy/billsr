import { Transaction } from '../models/Transaction.js'
import { applyEntry, balanceOn, loadSchemeStates, roundMoney, startsNewCycle } from './schemeOpening.js'
import { istDayLabel } from './istDay.js'

// One customer's statement for a period: opening balance, entries with running balance, and totals.
export async function buildCustomerStatement({ customerId, schemeFilter = {}, start, end }) {
  // Balances at the start of the selected period, per scheme: each resets on its own.
  const schemeStates = await loadSchemeStates({ customerId, schemeFilter, start })
  const openingBalance = balanceOn(schemeStates, start)

  // Fetch transactions in range
  const txList = await Transaction.find({
    customer_id: customerId,
    collect_date: { $gte: start, $lte: end },
    ...schemeFilter,
  })
    .sort({ collect_date: 1, _id: 1 })
    .populate('scheme_id', 'scheme_name reset_opening_monthly')
    .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'name userID' } })
    .lean()

  let cashReceipts = 0
  let transferReceipts = 0
  let cashPayments = 0
  let transferPayments = 0
  let cashReceiptCount = 0
  let transferReceiptCount = 0
  let cashPaymentCount = 0
  let transferPaymentCount = 0
  let cancelledCount = 0

  const formattedTransactions = txList.map((t) => {
    const isCancelled = t.transaction_status === 'C'
    const isPending = t.transaction_status === 'P'
    const amt = Number(t.transact_amt) || 0
    const isDeposit = (t.transact_type || 'D') === 'D'
    const isCash = (t.transact_mode || 'C') === 'C'

    if (isCancelled) {
      cancelledCount++
    } else {
      const sid = String(t.scheme_id?._id ?? t.scheme_id)
      const state = schemeStates.get(sid) ?? { balance: 0, reset: Boolean(t.scheme_id?.reset_opening_monthly) }
      const before = startsNewCycle(state.lastDate, t.collect_date, state.reset) ? 0 : state.balance
      schemeStates.set(sid, {
        ...state,
        balance: applyEntry(before, { transact_type: isDeposit ? 'D' : 'W', transact_amt: amt }),
        lastDate: t.collect_date,
      })
      if (isDeposit) {
        if (isCash) {
          cashReceipts = roundMoney(cashReceipts + amt)
          cashReceiptCount++
        } else {
          transferReceipts = roundMoney(transferReceipts + amt)
          transferReceiptCount++
        }
      } else {
        if (isCash) {
          cashPayments = roundMoney(cashPayments + amt)
          cashPaymentCount++
        } else {
          transferPayments = roundMoney(transferPayments + amt)
          transferPaymentCount++
        }
      }
    }

    const txDate = t.collect_date
    const d = txDate ? new Date(txDate) : new Date()

    return {
      _id: String(t._id),
      receiptNo: t.receipt_no,
      date: istDayLabel(d),
      time: d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }),
      rawDate: d.toISOString(),
      scheme: t.scheme_id?.scheme_name || 'Scheme',
      type: isDeposit ? 'CR' : 'DR',
      transactType: t.transact_type,
      mode: isCash ? 'Cash' : 'Transfer',
      transactMode: t.transact_mode || 'C',
      amount: amt,
      runningBalance: balanceOn(schemeStates, d),
      status: isCancelled ? 'Cancelled' : isPending ? 'Pending Cancellation' : 'Completed',
      statusCode: t.transaction_status,
      collectedBy: t.agent_id?.user_id?.name || 'Agent',
    }
  })

  const totalReceipts = cashReceipts + transferReceipts
  const totalPayments = cashPayments + transferPayments
  const netDifference = totalReceipts - totalPayments
  // As of the end of the period, or now when the period is still open.
  const closingBalance = balanceOn(schemeStates, new Date(Math.min(end.getTime(), Date.now())))

  // What monthly-reset schemes dropped on the 1st, so opening + received - paid - reset equals closing.
  const resetAmount = Math.max(roundMoney(openingBalance + netDifference - closingBalance), 0)

  return {
    openingBalance,
    summary: {
      receipts: {
        cash: cashReceipts,
        transfer: transferReceipts,
        total: totalReceipts,
        count: cashReceiptCount + transferReceiptCount,
        cashCount: cashReceiptCount,
        transferCount: transferReceiptCount,
      },
      payments: {
        cash: cashPayments,
        transfer: transferPayments,
        total: totalPayments,
        count: cashPaymentCount + transferPaymentCount,
        cashCount: cashPaymentCount,
        transferCount: transferPaymentCount,
      },
      netDifference,
      resetAmount,
      closingBalance,
      totalTransactions: txList.length,
      cancelledCount,
    },
    transactions: formattedTransactions,
  }
}
