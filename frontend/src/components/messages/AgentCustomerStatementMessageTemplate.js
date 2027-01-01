import { formatDateTimeDDMMYYYY } from '../../utils/dateFormat'
import { customerPortalLine } from '../../utils/customerPortal'

/**
 * Agent-side Customer Passbook Statement WhatsApp message template.
 * Edit this file to customize the customer statement message sent by agents.
 */
export function buildAgentCustomerStatementMessage({ reportData, agentName = '—' }) {
  const c = reportData.customer || {}
  const s = reportData.summary || {}
  const p = reportData.period || {}

  const pad = (val) =>
    Number(val || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })

  const lines = [
    `*CUSTOMER PASSBOOK STATEMENT*`,
    `*Bank:* ${reportData.bank?.name || '—'}`,
    `*Customer:* ${c.name} ${c.shopName ? `(${c.shopName})` : ''}`,
    `*Account:* ${c.accountNo || ''}`,
    `*Period:* ${p.label || 'Today'}`,
    `--------------------------------`,
    `*Opening Balance:* ₹${pad(reportData.openingBalance)}`,
    `*Total Receipts (CR):* ₹${pad(s.receipts?.total)}`,
    `  • Cash Receipts: ₹${pad(s.receipts?.cash)} (${s.receipts?.cashCount || 0} tx)`,
    `  • Transfer Receipts: ₹${pad(s.receipts?.transfer)} (${s.receipts?.transferCount || 0} tx)`,
    `*Total Payments (DR):* ₹${pad(s.payments?.total)}`,
    `  • Cash Payments: ₹${pad(s.payments?.cash)} (${s.payments?.cashCount || 0} tx)`,
    `  • Transfer Payments: ₹${pad(s.payments?.transfer)} (${s.payments?.transferCount || 0} tx)`,
    `*Net Cash Flow:* ₹${pad(s.netDifference)}`,
    ...(s.resetAmount > 0 ? [`*Month reset:* -₹${pad(s.resetAmount)}`] : []),
    `*Closing Balance:* ₹${pad(s.closingBalance)}`,
    `--------------------------------`,
    `*Transactions List (${reportData.transactions?.length || 0}):*`,
  ]

  const txs = reportData.transactions || []
  txs.slice(0, 15).forEach((tx, idx) => {
    lines.push(
      `${idx + 1}. ${tx.date} ${tx.time} | #${tx.receiptNo} | ${tx.type} (${tx.mode}): ₹${tx.amount} | Bal: ₹${tx.runningBalance}`,
    )
  })

  if (txs.length > 15) {
    lines.push(`... and ${txs.length - 15} more records`)
  }

  lines.push(`--------------------------------`)
  lines.push(`Agent: ${reportData.agent?.name || agentName || '—'}`)
  lines.push(`Generated: ${formatDateTimeDDMMYYYY(new Date())}`)
  lines.push(`Thank you for banking with us!`)
  lines.push(customerPortalLine())

  return lines.join('\n')
}
