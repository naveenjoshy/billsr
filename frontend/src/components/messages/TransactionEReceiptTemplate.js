import { money as defaultMoney } from '../../utils/money'
import { customerPortalUrl } from '../../utils/customerPortal'

/**
 * Digital E-Receipt message template (WhatsApp & message preview).
 * Edit this file to customize the digital transaction receipt wording and layout.
 */
export function buildTransactionEReceiptMessage({
  bankName = '—',
  isDuplicate = false,
  isDeposit = true,
  isCash = true,
  receiptNo = '—',
  amount = 0,
  customerName = '—',
  customerAcct = '—',
  schemeName = '—',
  openingBal = null,
  newBal = null,
  txDate = '—',
  agentName = '—',
  agentPhone = '',
  bankPhone = '',
  hasStatement = false,
  money = defaultMoney,
}) {
  const heading = isDuplicate
    ? '*DUPLICATE TRANSACTION RECEIPT*'
    : '*TRANSACTION RECEIPT*'

  return (
    `*${bankName}*\n` +
    `*Bank Phone:* ${bankPhone || '—'}\n` +
    `--------------------------------\n` +
    `${heading}\n` +
    `*Receipt No:* #${receiptNo}${isDuplicate ? ' (DUPLICATE)' : ''}\n` +
    `*Type:* ${isDeposit ? 'DEPOSIT' : 'PAYOUT'}\n` +
    `*Mode:* ${isCash ? 'Cash' : 'Transfer'}\n` +
    `*Amount:* ${money(amount)}\n` +
    `*Customer:* ${customerName} (${customerAcct})\n` +
    `*Scheme:* ${schemeName}\n` +
    (openingBal != null ? `*Opening Balance:* ${money(openingBal)}\n` : '') +
    (newBal != null ? `*New Balance:* ${money(newBal)}\n` : '') +
    `*Date/Time:* ${txDate}\n` +
    `*Agent:* ${agentName}\n` +
    `*Agent Phone:* ${agentPhone || '—'}\n` +
    (hasStatement ? `*View your statement:* ${customerPortalUrl()}\n` : '') +
    (isDuplicate ? `--------------------------------\nThis is a duplicate copy.` : '')
  )
}
