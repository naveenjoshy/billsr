import { QRCodeCanvas } from 'qrcode.react'
import { encodeCustomerQr, shareCustomerQrOnWhatsapp } from '../utils/qrPayload'
import succPrinterIcon from '../assets/agent/succ-printer.svg'
import txShareWhatsappIcon from '../assets/agent/tx-share-whatsapp.svg'
import './CustomerQrPassCard.css'

export default function CustomerQrPassCard({
  customer,
  bankName,
  canvasId = 'customer-qr-pass-canvas',
  toast,
}) {
  if (!customer?._id) return null

  const qrValue = encodeCustomerQr(customer._id)
  const schemesText = Array.isArray(customer.enrolledSchemes)
    ? customer.enrolledSchemes.map((s) => s.name || s.schemeName).filter(Boolean).join(', ')
    : customer.enrolledSchemes

  const handlePrint = () => {
    window.print()
    if (toast) {
      toast.info('Thermal QR pass dispatched to printer.', 'Thermal Printer', 2400)
    }
  }

  const handleShare = () => {
    shareCustomerQrOnWhatsapp({ customer, bankName, canvasId, toast })
  }

  return (
    <div className="qr-pass-wrap">
      <div className="qr-pass-slip qr-pass-print-target">
        <div className="qr-pass-header">
          <strong>{bankName || 'BILLSR COLLECTION PASS'}</strong>
          <span>CUSTOMER QR IDENTITY</span>
        </div>

        <div className="qr-pass-qr-box">
          <QRCodeCanvas
            id={canvasId}
            value={qrValue}
            size={176}
            level="M"
            includeMargin
          />
        </div>

        <div className="qr-pass-details">
          <div className="qr-pass-shop">{customer.shopName || customer.name}</div>
          <div className="qr-pass-row">
            <span>Customer</span>
            <strong>{customer.name}</strong>
          </div>
          <div className="qr-pass-row">
            <span>Phone</span>
            <strong>{customer.phone || '—'}</strong>
          </div>
          {customer.accountNo && (
            <div className="qr-pass-row">
              <span>Account</span>
              <strong>{customer.accountNo}</strong>
            </div>
          )}
          <div className="qr-pass-row">
            <span>Pass ID</span>
            <strong>{String(customer._id).slice(-8).toUpperCase()}</strong>
          </div>
          {customer.receiptNo && (
            <div className="qr-pass-row">
              <span>Receipt</span>
              <strong>#{customer.receiptNo}</strong>
            </div>
          )}
          {schemesText && (
            <div className="qr-pass-schemes">Schemes: {schemesText}</div>
          )}
        </div>

        <div className="qr-pass-footer">Scan this QR during daily collection</div>
      </div>

      <div className="qr-pass-actions">
        <button type="button" className="qr-pass-btn is-print" onClick={handlePrint}>
          <img src={succPrinterIcon} alt="" width="16" height="16" />
          <span>Print Thermal QR</span>
        </button>

        <button type="button" className="qr-pass-btn is-whatsapp" onClick={handleShare}>
          <img src={txShareWhatsappIcon} alt="" width="16" height="16" />
          <span>Share WhatsApp</span>
        </button>
      </div>
    </div>
  )
}
