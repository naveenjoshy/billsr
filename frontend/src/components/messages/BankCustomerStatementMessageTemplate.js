import { money as defaultMoney } from '../../utils/money'
import { formatDateDDMMYYYY } from '../../utils/dateFormat'
import { customerPortalLine } from '../../utils/customerPortal'

/**
 * Bank-side Customer Transaction Statement WhatsApp message template.
 * Edit this file to customize the statement message sent from the bank portal.
 */
export function buildBankCustomerStatementMessage({ reportData, money = defaultMoney }) {
  const lines = [
    `*BANK TRANSACTION STATEMENT*`,
    `*${reportData.bank?.name || '-'}*`,
    `--------------------------------`,
    `*Customer:* ${reportData.customer?.name} (${reportData.customer?.shopName || '-'})`,
    `*Account:* ${reportData.customer?.accountNo}`,
    `*Period:* ${reportData.period?.label}`,
    `*Assigned Agent:* ${reportData.customer?.assignedAgent?.name || '-'}`,
    `--------------------------------`,
    `*Opening Balance:* ${money(reportData.openingBalance)}`,
    `*Cash Receipts (+):* ${money(reportData.summary?.receipts?.cash)} (${reportData.summary?.receipts?.cashCount || 0} tx)`,
    `*Transfer Receipts (+):* ${money(reportData.summary?.receipts?.transfer)} (${reportData.summary?.receipts?.transferCount || 0} tx)`,
    `*Total Receipts (CR):* ${money(reportData.summary?.receipts?.total)}`,
    `*Cash Payments (-):* ${money(reportData.summary?.payments?.cash)} (${reportData.summary?.payments?.cashCount || 0} tx)`,
    `*Transfer Payments (-):* ${money(reportData.summary?.payments?.transfer)} (${reportData.summary?.payments?.transferCount || 0} tx)`,
    `*Total Payments (DR):* ${money(reportData.summary?.payments?.total)}`,
    `--------------------------------`,
    `*Net Movement:* ${money(reportData.summary?.netDifference)}`,
    ...(reportData.summary?.resetAmount > 0 ? [`*Month reset:* -${money(reportData.summary.resetAmount)}`] : []),
    `*Closing Balance:* ${money(reportData.summary?.closingBalance)}`,
    `*Total Records:* ${reportData.summary?.totalTransactions || 0}`,
    `--------------------------------`,
    `_Generated on ${formatDateDDMMYYYY(new Date())} by Billsr._`,
    customerPortalLine(),
  ]

  return lines.join('\n')
}
