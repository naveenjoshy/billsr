import { useEffect, useRef, useState } from 'react'
import { Html5Qrcode } from 'html5-qrcode'
import './QrScannerModal.css'

const READER_ELEMENT_ID = 'billsr-agent-qr-reader'

export default function QrScannerModal({ isOpen, onClose, onScanSuccess }) {
  const scannerRef = useRef(null)
  const lastCodeRef = useRef('')
  const [cameraError, setCameraError] = useState('')
  const [manualCode, setManualCode] = useState('')

  useEffect(() => {
    if (!isOpen) return undefined

    let cancelled = false
    lastCodeRef.current = ''

    const scanner = new Html5Qrcode(READER_ELEMENT_ID)
    scannerRef.current = scanner

    scanner
      .start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 200, height: 200 } },
        (decodedText) => {
          // Only a repeat is ignored: after a wrong code, the next one must still be read.
          if (cancelled || lastCodeRef.current === decodedText) return
          lastCodeRef.current = decodedText
          onScanSuccess(decodedText)
        },
        () => { },
      )
      .then(() => {
        if (!cancelled) setCameraError('')
      })
      .catch((err) => {
        if (cancelled) return
        const msg = err instanceof Error ? err.message : String(err || '')
        setCameraError(
          msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('notallowed')
            ? 'Camera permission denied. Allow camera access or enter Account Number below.'
            : 'Unable to start camera. Enter Account Number below.',
        )
      })

    return () => {
      cancelled = true
      const active = scannerRef.current
      scannerRef.current = null
      if (active) {
        active
          .stop()
          .then(() => active.clear())
          .catch(() => { })
      }
    }
  }, [isOpen, onScanSuccess])

  if (!isOpen) return null

  const handleManualSubmit = (e) => {
    e.preventDefault()
    if (!manualCode.trim()) return
    onScanSuccess(manualCode.trim())
  }

  return (
    <div
      className="qr-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-scanner-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="qr-modal-card">
        <div className="qr-modal-head">
          <div>
            <h3 id="qr-scanner-title">Scan Customer QR Pass</h3>
            <p className="qr-modal-sub">Point camera at customer&apos;s QR sticker or digital pass</p>
          </div>
          <button
            type="button"
            className="qr-modal-close"
            onClick={onClose}
            aria-label="Close QR scanner"
          >
            ✕
          </button>
        </div>

        <div className="qr-reader-frame">
          <div id={READER_ELEMENT_ID} className="qr-reader-viewport" />
          {cameraError && <p className="qr-camera-error">{cameraError}</p>}
        </div>

        <form className="qr-manual-form" onSubmit={handleManualSubmit}>
          <input
            type="text"
            className="qr-manual-input"
            placeholder="Or paste QR code / Account Number..."
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
          />
          <button type="submit" className="qr-manual-btn" disabled={!manualCode.trim()}>
            Go
          </button>
        </form>
      </div>
    </div>
  )
}
