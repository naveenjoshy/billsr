import { Transaction } from '../models/Transaction.js'
import { computeReportOpening, roundMoney } from './schemeOpening.js'
import { istDayLabel } from './istDay.js'

// One customer's statement for a period: opening balance, entries with running balance, and totals.
export async function buildCustomerStatement({ customerId, schemeFilter = {}, start, end }) {
  // Opening balance at the start of the selected period
  const openingBalance = await computeReportOpening({ customerId, schemeFilter, start, end })

  // Fetch transactions in range
  const txList = await Transaction.find({
    customer_id: customerId,
    collect_date: { $gte: start, $lte: end },
    ...schemeFilter,
  })
    .sort({ collect_date: 1, _id: 1 })
    .populate('scheme_id', 'scheme_name')
    .populate({ path: 'agent_id', populate: { path: 'user_id', select: 'name userID' } })
    .lean()

  let runningBal = openingBalance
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
      if (isDeposit) {
        runningBal = roundMoney(runningBal + amt)
        if (isCash) {
          cashReceipts = roundMoney(cashReceipts + amt)
          cashReceiptCount++
        } else {
          transferReceipts = roundMoney(transferReceipts + amt)
          transferReceiptCount++
        }
      } else {
        runningBal = roundMoney(Math.max(runningBal - amt, 0))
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
      runningBalance: runningBal,
      status: isCancelled ? 'Cancelled' : isPending ? 'Pending Cancellation' : 'Completed',
      statusCode: t.transaction_status,
      collectedBy: t.agent_id?.user_id?.name || 'Agent',
    }
  })

  const totalReceipts = cashReceipts + transferReceipts
  const totalPayments = cashPayments + transferPayments
  const netDifference = totalReceipts - totalPayments
  const closingBalance = openingBalance + netDifference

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
      closingBalance,
      totalTransactions: txList.length,
      cancelledCount,
    },
    transactions: formattedTransactions,
  }
}
