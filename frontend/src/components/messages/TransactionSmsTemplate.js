import { money as defaultMoney } from '../../utils/money'
import { customerPortalUrl } from '../../utils/customerPortal'

/**
 * SMS e-Slip message template for transactions (fresh & duplicate).
 * Edit this file to customize the short SMS wording.
 */
export function buildTransactionSmsMessage({
  bankName = '—',
  isDuplicate = false,
  isDeposit = true,
  amount = 0,
  customerName = '—',
  customerAcct = '—',
  receiptNo = '—',
  newBal = null,
  txDate = '—',
  hasStatement = false,
  money = defaultMoney,
}) {
  const action = isDeposit ? 'Deposit' : 'Payout'
  const statement = hasStatement ? ` Statement: ${customerPortalUrl()}` : ''
  if (isDuplicate) {
    return `${bankName} [DUPLICATE]: ${action} of ${money(amount)} confirmed. Slip #${receiptNo}. Customer: ${customerName}.${statement}`
  }
  return `${bankName}: ${action} of ${money(amount)} confirmed for A/c ${customerAcct}. Ref: #${receiptNo}. New Bal: ${money(newBal)}. Txn Date: ${txDate}.${statement}`
}
