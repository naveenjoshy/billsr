const PREFIX = 'BILLSR:CUST:'
const OBJECT_ID_RE = /^[a-f\d]{24}$/i

export function encodeCustomerQr(customerId) {
  return `${PREFIX}${String(customerId || '').trim()}`
}

export function decodeCustomerQr(rawText) {
  if (!rawText || typeof rawText !== 'string') return null
  const trimmed = rawText.trim()

  if (trimmed.startsWith(PREFIX)) {
    const id = trimmed.slice(PREFIX.length).trim()
    return OBJECT_ID_RE.test(id) ? id : null
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed)
      const candidate = String(parsed?.customerId || parsed?._id || '').trim()
      return OBJECT_ID_RE.test(candidate) ? candidate : null
    } catch {
      return null
    }
  }

  return OBJECT_ID_RE.test(trimmed) ? trimmed : null
}

export async function shareCustomerQrOnWhatsapp({
  customer,
  bankName,
  canvasId = 'customer-qr-pass-canvas',
  toast,
}) {
  if (!customer?._id) return
  const qrValue = encodeCustomerQr(customer._id)
  const cleanPhone = customer.phone
    ? String(customer.phone).replace(/[^0-9]/g, '')
    : ''
  const schemesText = Array.isArray(customer.enrolledSchemes)
    ? customer.enrolledSchemes.map((s) => s.name || s.schemeName).filter(Boolean).join(', ')
    : customer.enrolledSchemes || 'Daily Collection'

  const shareText =
    `*${bankName || 'Billsr Daily Collection'} — Customer QR Pass*\n` +
    `*Shop:* ${customer.shopName || customer.name}\n` +
    `*Customer:* ${customer.name}\n` +
    `*Customer ID:* ${customer._id}\n` +
    `*Schemes:* ${schemesText}\n` +
    (customer.receiptNo ? `*Opening Slip:* #${customer.receiptNo}\n` : '') +
    `*QR Pass Code:* ${qrValue}`

  const canvas = document.getElementById(canvasId)
  if (canvas && navigator.share && navigator.canShare) {
    try {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (blob) {
        const file = new File(
          [blob],
          `qr-pass-${String(customer._id).slice(-6)}.png`,
          { type: 'image/png' },
        )
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: `${customer.shopName || customer.name} QR Pass`,
            text: shareText,
          })
          return
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') return
    }
  }

  const url = cleanPhone
    ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(shareText)}`
    : `https://api.whatsapp.com/send?text=${encodeURIComponent(shareText)}`
  window.open(url, '_blank')
  if (toast) {
    toast.info(
      `Sharing customer QR pass via WhatsApp to ${customer.phone || 'customer'}...`,
      'WhatsApp Dispatch',
      2200,
    )
  }
}
