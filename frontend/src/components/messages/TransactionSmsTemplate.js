const defaultMoney = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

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
  money = defaultMoney,
}) {
  const action = isDeposit ? 'Deposit' : 'Payout'
  if (isDuplicate) {
    return `${bankName} [DUPLICATE]: ${action} of ${money(amount)} confirmed. Slip #${receiptNo}. Customer: ${customerName}.`
  }
  return `${bankName}: ${action} of ${money(amount)} confirmed for A/c ${customerAcct}. Ref: #${receiptNo}. New Bal: ${money(newBal)}. Txn Date: ${txDate}.`
}
