import { customerPortalLine } from '../../utils/customerPortal'

/**
 * Customer QR Pass WhatsApp share message template.
 * Edit this file to customize the QR pass share message.
 */
export function buildQrPassShareMessage({ customer, bankName, qrValue }) {
  return (
    `*${bankName || 'Billsr Daily Collection'} — Customer QR Pass*\n` +
    `*Shop:* ${customer.shopName || customer.name}\n` +
    `*Customer:* ${customer.name}\n` +
    `*Customer ID:* ${customer._id}\n` +
    `*QR Pass Code:* ${qrValue}\n` +
    customerPortalLine()
  )
}
