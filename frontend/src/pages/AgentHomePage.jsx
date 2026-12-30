import { lazy, useState, useEffect, useCallback, useMemo, useRef } from 'react'
import {
  getAgentHome,
  getAgentTransaction,
  requestTransactionCancellation,
  withdrawCancellationRequest,
} from '../services/agentService'
import { useToast } from '../context/ToastContext'
import { useSocketEvent } from '../hooks/useSocketEvent'
import { money, moneyShort } from '../utils/money'
// Sub-screens load on demand; the nearest Suspense boundary (in main.jsx) shows the fallback.
const AgentCustomerOnboardingPage = lazy(() => import('./AgentCustomerOnboardingPage'))
const AgentTransactionPage = lazy(() => import('./AgentTransactionPage'))
const AgentTransactionConfirmationPage = lazy(() => import('./AgentTransactionConfirmationPage'))
const AgentLedgerPage = lazy(() => import('./AgentLedgerPage'))
import './AgentHomePage.css'
// The handover popup's backdrop and card styles live in this file.
import './AgentCustomersPage.css'

import succPrinterIcon from '../assets/agent/succ-printer.svg'
import succDigitalReceiptIcon from '../assets/agent/succ-digital-receipt.svg'
import txShareWhatsappIcon from '../assets/agent/tx-share-whatsapp.svg'
import txShareSmsIcon from '../assets/agent/tx-share-sms.svg'

import cashLimitIcon from '../assets/agent/cash-limit.svg'
import collectedIcon from '../assets/agent/collected.svg'
import payoutsIcon from '../assets/agent/payouts.svg'
import cashInHandIcon from '../assets/agent/cash-in-hand.svg'
import scanQrIcon from '../assets/agent/scan-qr.svg'
import transactActionIcon from '../assets/agent/transact-action.svg'
import payoutIcon from '../assets/agent/payout.svg'
import printSlipIcon from '../assets/agent/print-slip.svg'
import handoverIcon from '../assets/agent/handover.svg'
import storeCheckIcon from '../assets/agent/store-check.svg'
import storeNextIcon from '../assets/agent/store-next.svg'
const AgentCustomersPage = lazy(() => import('./AgentCustomersPage'))
const AgentCollectionRoutePage = lazy(() => import('./AgentCollectionRoutePage'))
const AgentHandoverPage = lazy(() => import('./AgentHandoverPage'))
import AgentBottomNav from '../components/AgentBottomNav'
import AgentHeader from '../components/AgentHeader'
import { formatDateTimeDDMMYYYY } from '../utils/dateFormat'
import QrScannerModal from '../components/QrScannerModal'
import { canHandover } from '../utils/handoverSlip'
import { decodeCustomerQr } from '../utils/qrPayload'
import { googleMapsDirectionsUrl } from '../utils/maps'
import { normalizePhoneDigits, PHONE_DIGITS, PHONE_PREFIX } from '../utils/validators'
import PhoneInput from '../components/PhoneInput'
import { buildTransactionEReceiptMessage } from '../components/messages/TransactionEReceiptTemplate'
import { buildTransactionSmsMessage } from '../components/messages/TransactionSmsTemplate'
import { Loader } from '../components/Loader'

const formatTime = (dateStr) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  return d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true })
}

export default function AgentHomePage({ user, onLoggedOut }) {
  const [homeData, setHomeData] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [activeTab, setActiveTab] = useState('home')

  // Transact Screen Pre-selection State
  const [transactType, setTransactType] = useState('D')
  const [selectedCustomerId, setSelectedCustomerId] = useState('')
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false)

  const [isRefreshing, setIsRefreshing] = useState(false)

  // Transaction Details & Cancellation Action Popup Menu State
  const [selectedTx, setSelectedTx] = useState(null)
  const [duplicateReceiptTx, setDuplicateReceiptTx] = useState(null)
  const [ereceiptPhone, setEreceiptPhone] = useState('')
  const [showEreceiptSection, setShowEreceiptSection] = useState(false)
  const [showCancelForm, setShowCancelForm] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [isSubmittingCancel, setIsSubmittingCancel] = useState(false)
  const [isWithdrawingCancel, setIsWithdrawingCancel] = useState(false)

  const { toast } = useToast()
  const lastLimitAlertAtRef = useRef(0)

  const reloadHomeData = useCallback(async () => {
    try {
      const res = await getAgentHome()
      setHomeData(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to live agent dashboard.')
    }
  }, [])

  useSocketEvent(
    ['transaction:created', 'transaction:status_updated', 'customer:updated', 'handover:verified', 'agent:updated', 'reconnect'],
    (payload, eventName) => {
      reloadHomeData()
      if (eventName === 'handover:verified') {
        toast.success('Your cash handover has been verified by the bank.', 'Handover Verified')
      } else if (eventName === 'transaction:status_updated' && payload?.status === 'C') {
        toast.info(`Cancellation approved for receipt ${payload.receiptNo || ''}.`, 'Transaction Cancelled')
      } else if (eventName === 'agent:updated' && payload?.cashHoldingLimit != null) {
        toast.info('Your cash holding parameters were updated by the bank.', 'Limit Updated')
      }
    },
    { debounceMs: 300 },
  )

  // Notify the agent every 5 minutes while cash holding amount or holding days limit is exceeded.
  useEffect(() => {
    const LIMIT_ALERT_INTERVAL_MS = 5 * 60 * 1000
    const cashHold = homeData?.cashHold
    if (!cashHold) return undefined

    const held = Number(cashHold.held || 0)
    const limit = Number(cashHold.limit || 0)
    const dayNumber = Number(cashHold.dayNumber || 0)
    const holdingDays = Number(cashHold.holdingDays || 0)

    const cashLimitOver = limit > 0 && held > limit
    const daysLimitOver = held > 0 && holdingDays > 0 && dayNumber > holdingDays

    if (!cashLimitOver && !daysLimitOver) {
      lastLimitAlertAtRef.current = 0
      return undefined
    }

    const notifyLimitOver = () => {
      const msg =
        cashLimitOver && daysLimitOver
          ? `Cash holding limit (${moneyShort(held)} / ${moneyShort(limit)}) and holding days limit (Day ${dayNumber} of ${holdingDays}) exceeded. Please complete bank handover.`
          : cashLimitOver
            ? `Cash holding limit exceeded: ${moneyShort(held)} held (limit ${moneyShort(limit)}). Please complete bank handover.`
            : `Cash holding days limit exceeded: Day ${dayNumber} of ${holdingDays} max. Please complete bank handover.`

      toast.warning(msg, 'Holding Limit Exceeded', 8000)
      lastLimitAlertAtRef.current = Date.now()
    }

    if (Date.now() - lastLimitAlertAtRef.current >= LIMIT_ALERT_INTERVAL_MS) {
      notifyLimitOver()
    }

    const timer = window.setInterval(() => {
      notifyLimitOver()
    }, LIMIT_ALERT_INTERVAL_MS)

    return () => window.clearInterval(timer)
  }, [homeData?.cashHold, toast])

  const handleRefresh = async () => {
    setIsRefreshing(true)
    try {
      await reloadHomeData()
    } catch {
      toast.error('Failed to reload transactions.', 'Network Error')
    } finally {
      setIsRefreshing(false)
    }
  }

  const handleCancelRequestSubmit = async (e) => {
    e.preventDefault()
    if (!selectedTx?._id) return
    const trimmedReason = cancelReason.trim()
    if (!trimmedReason) {
      toast.error('Please enter a cancellation reason.', 'Reason Required')
      return
    }

    const targetTx = selectedTx
    const prevHomeData = homeData
    setIsSubmittingCancel(true)
    setSelectedTx(null)
    setShowCancelForm(false)
    setCancelReason('')

    setHomeData((prev) => {
      if (!prev) return prev
      const patchRow = (tx) =>
        tx._id === targetTx._id
          ? {
              ...tx,
              statusCode: 'P',
              status: 'Pending Cancellation',
              cancellationReason: trimmedReason,
            }
          : tx
      return {
        ...prev,
        todayTransactions: (prev.todayTransactions || []).map(patchRow),
        queue: prev.queue ? { ...prev.queue, items: (prev.queue.items || []).map(patchRow) } : prev.queue,
      }
    })

    try {
      await requestTransactionCancellation(targetTx._id, trimmedReason)
      try {
        localStorage.setItem('billsr:cancellations-updated', Date.now().toString())
        window.dispatchEvent(new CustomEvent('bank:cancellations-updated'))
      } catch {
        // Safe fallback
      }
      await reloadHomeData()
    } catch (err) {
      setHomeData(prevHomeData)
      setSelectedTx(targetTx)
      setShowCancelForm(true)
      setCancelReason(trimmedReason)
      toast.error(err instanceof Error ? err.message : 'Failed to submit cancellation request.', 'Error')
    } finally {
      setIsSubmittingCancel(false)
    }
  }

  const handleWithdrawCancellation = async () => {
    if (!selectedTx?._id) return
    const targetTx = selectedTx
    const prevHomeData = homeData
    setIsWithdrawingCancel(true)
    try {
      // Recheck latest status before attempting withdrawal
      let freshTx = null
      try {
        const checkRes = await getAgentTransaction(targetTx._id)
        freshTx = checkRes?.transaction
      } catch {
        // Continue if initial probe fails
      }

      if (freshTx && (freshTx.statusCode === 'C' || freshTx.status === 'Cancelled')) {
        setSelectedTx((prev) => (prev ? { ...prev, ...freshTx, statusCode: 'C', status: 'Cancelled' } : prev))
        setHomeData((prev) => {
          if (!prev) return prev
          const currentQueue = prev.todayTransactions || prev.queue?.items || []
          const updated = currentQueue.map((tx) =>
            tx._id === freshTx._id ? { ...tx, ...freshTx, statusCode: 'C', status: 'Cancelled' } : tx,
          )
          return {
            ...prev,
            todayTransactions: updated,
            queue: prev.queue ? { ...prev.queue, items: updated } : prev.queue,
          }
        })
        toast.error('This transaction is already cancelled by the bank.', 'Already Cancelled', 3500)
        return
      }

      setSelectedTx(null)
      setShowCancelForm(false)
      setCancelReason('')
      setHomeData((prev) => {
        if (!prev) return prev
        const patchRow = (tx) =>
          tx._id === targetTx._id
            ? { ...tx, statusCode: 'A', status: 'Completed', cancellationReason: null }
            : tx
        return {
          ...prev,
          todayTransactions: (prev.todayTransactions || []).map(patchRow),
          queue: prev.queue ? { ...prev.queue, items: (prev.queue.items || []).map(patchRow) } : prev.queue,
        }
      })

      await withdrawCancellationRequest(targetTx._id)
      try {
        localStorage.setItem('billsr:cancellations-updated', Date.now().toString())
        window.dispatchEvent(new CustomEvent('bank:cancellations-updated'))
      } catch {
        // Safe fallback
      }
      await reloadHomeData()
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      if (
        errMsg.toLowerCase().includes('already cancelled') ||
        err?.status === 409 ||
        err?.isCancelled
      ) {
        toast.error('This transaction is already cancelled by the bank.', 'Already Cancelled', 3500)
        setSelectedTx({ ...targetTx, statusCode: 'C', status: 'Cancelled' })
        await reloadHomeData()
      } else {
        setHomeData(prevHomeData)
        setSelectedTx(targetTx)
        toast.error(errMsg || 'Failed to withdraw cancellation request.', 'Error')
      }
    } finally {
      setIsWithdrawingCancel(false)
    }
  }

  // Recheck status when transaction details are opened / displayed
  useEffect(() => {
    if (!selectedTx?._id) return
    let isCancelled = false

    getAgentTransaction(selectedTx._id)
      .then((res) => {
        if (isCancelled || !res?.transaction) return
        const fresh = res.transaction
        setSelectedTx((prev) => (prev && prev._id === fresh._id ? { ...prev, ...fresh } : prev))
        setHomeData((prev) => {
          if (!prev) return prev
          const currentQueue = prev.todayTransactions || prev.queue?.items || []
          const updated = currentQueue.map((tx) =>
            tx._id === fresh._id ? { ...tx, ...fresh } : tx,
          )
          return {
            ...prev,
            todayTransactions: updated,
            queue: prev.queue ? { ...prev.queue, items: updated } : prev.queue,
          }
        })
      })
      .catch((err) => {
        console.warn('Unable to recheck transaction status on modal display:', err)
      })

    return () => {
      isCancelled = true
    }
  }, [selectedTx?._id])

  // Live listener for cancellations updated across tabs or windows
  useEffect(() => {
    const handleCancellationsUpdated = () => {
      reloadHomeData()
    }
    const handleStorage = (e) => {
      if (e.key === 'billsr:cancellations-updated') {
        reloadHomeData()
      }
    }
    window.addEventListener('bank:cancellations-updated', handleCancellationsUpdated)
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener('bank:cancellations-updated', handleCancellationsUpdated)
      window.removeEventListener('storage', handleStorage)
    }
  }, [reloadHomeData])

  useEffect(() => {
    let isMounted = true
    getAgentHome()
      .then((res) => {
        if (!isMounted) return
        setHomeData(res)
      })
      .catch((err) => {
        if (!isMounted) return
        setError(err instanceof Error ? err.message : 'Unable to connect to live agent dashboard.')
      })
      .finally(() => {
        if (isMounted) setIsLoading(false)
      })

    return () => {
      isMounted = false
    }
  }, [])

  const hold = homeData?.cashHold
  const today = homeData?.today
  const queue = homeData?.queue
  const todayTransactions = useMemo(() => {
    const list = homeData?.todayTransactions || queue?.items || []
    return [...list].sort((a, b) => {
      const timeA = a.transactTime || a.at ? new Date(a.transactTime || a.at).getTime() : 0
      const timeB = b.transactTime || b.at ? new Date(b.transactTime || b.at).getTime() : 0
      if (timeB !== timeA) return timeB - timeA
      return String(b._id || '').localeCompare(String(a._id || ''))
    })
  }, [homeData?.todayTransactions, queue?.items])
  // Entries still waiting from earlier days are listed, but not counted as today's.
  const todayCount = todayTransactions.filter((t) => !t.earlierDay).length
  const utilization = hold ? Number(hold.utilization || 0) : 0
  const barWidth = Math.min(Math.max(utilization, 0), 100)

  const hasCustomers = Boolean(homeData?.customers?.length)

  const handleAction = (actionKey) => {
    if (actionKey === 'transact' || actionKey === 'deposit') {
      setSelectedCustomerId('')
      setTransactType('D')
      setActiveTab('transact')
    } else if (actionKey === 'payout') {
      setSelectedCustomerId('')
      setTransactType('W')
      setActiveTab('transact')
    } else if (actionKey === 'qr') {
      setIsQrScannerOpen(true)
    } else if (actionKey === 'print') {
      const latestTx = todayTransactions[0] || homeData?.lastTransaction
      if (latestTx) {
        setDuplicateReceiptTx(latestTx)
      }
    } else if (actionKey === 'handover') {
      setActiveTab('handover')
    }
  }

  const selectedTxMessagePreview = useMemo(() => {
    if (!selectedTx) return ''
    const bName = homeData?.agent?.bankName || user?.bankName || '—'
    const isDeposit = selectedTx.type === 'D'
    const isCash = selectedTx.mode === 'C'
    const txDate = selectedTx.at
      ? formatDateTimeDDMMYYYY(selectedTx.at).toUpperCase()
      : '—'
    const customerAcct = selectedTx.customerId ? `#${String(selectedTx.customerId).slice(-6).toUpperCase()}` : '—'
    const aName = homeData?.agent?.name || user?.name || '—'
    const aPhone = homeData?.agent?.phone || user?.phone || ''
    const openingBal =
      selectedTx.openingBalance ??
      selectedTx.balance_snapshot?.old_balance ??
      selectedTx.balance_snapshot?.opening_bal

    return buildTransactionEReceiptMessage({
      bankName: bName,
      isDuplicate: true,
      isDeposit,
      isCash,
      receiptNo: selectedTx.receiptNo,
      amount: selectedTx.amount,
      customerName: selectedTx.customer,
      customerAcct,
      schemeName: selectedTx.scheme,
      openingBal,
      txDate,
      agentName: aName,
      agentPhone: aPhone,
      money,
    })
  }, [selectedTx, homeData?.agent, user])

  const handleQrDecoded = useCallback(
    (rawText) => {
      const trimmed = String(rawText || '').trim()
      const decodedId = decodeCustomerQr(trimmed)
      const matchedCustomer = decodedId
        ? homeData?.customers?.find((c) => c._id === decodedId)
        : homeData?.customers?.find(
          (c) => String(c.accountNo || '').trim().toLowerCase() === trimmed.toLowerCase(),
        )
      const customerId = decodedId || matchedCustomer?._id
      if (!customerId) {
        toast.error(
          'Unrecognized QR code or Account Number. Scan a valid pass or enter a valid Account Number.',
          'Invalid QR / Account',
        )
        return
      }
      setIsQrScannerOpen(false)
      setSelectedCustomerId(customerId)
      setTransactType('D')
      setActiveTab('transact')
    },
    [homeData?.customers, toast],
  )

  const handleModalShareWhatsapp = () => {
    if (!selectedTx) return
    const cleanPhone = ereceiptPhone.length === PHONE_DIGITS ? `91${ereceiptPhone}` : ''
    const url = cleanPhone
      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(selectedTxMessagePreview)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(selectedTxMessagePreview)}`
    window.open(url, '_blank')
  }

  const handleModalSendSms = () => {
    if (!selectedTx) return
    const bName = homeData?.agent?.bankName || user?.bankName || '—'
    const cleanPhone = ereceiptPhone.length === PHONE_DIGITS ? `${PHONE_PREFIX}${ereceiptPhone}` : ''
    const shortSms = buildTransactionSmsMessage({
      bankName: bName,
      isDuplicate: true,
      isDeposit: selectedTx.type === 'D',
      amount: selectedTx.amount,
      customerName: selectedTx.customer,
      receiptNo: selectedTx.receiptNo,
      money,
    })
    if (navigator.clipboard) {
      navigator.clipboard.writeText(shortSms)
    }
    if (cleanPhone) {
      window.location.href = `sms:${cleanPhone}?body=${encodeURIComponent(shortSms)}`
    }
  }

  const handleModalPrintDuplicate = () => {
    if (!selectedTx) return
    setDuplicateReceiptTx(selectedTx)
  }

  const renderTransactionModal = () => {
    if (!selectedTx) return null
    return (
      <div
        className="agent-modal-backdrop"
        onClick={(e) => {
          if (e.target === e.currentTarget && !isSubmittingCancel && !isWithdrawingCancel) {
            setSelectedTx(null)
          }
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tx-popup-title"
      >
        <div className="agent-modal-card agent-tx-popup-menu">
          {/* Header */}
          <div className="agent-modal-head">
            <div>
              <h3 id="tx-popup-title">Transaction Details</h3>
              <span className="agent-tx-popup-ref">Receipt #{selectedTx.receiptNo}</span>
            </div>
            <button
              type="button"
              className="agent-modal-close"
              onClick={() => setSelectedTx(null)}
              disabled={isSubmittingCancel || isWithdrawingCancel}
              aria-label="Close menu"
            >
              ×
            </button>
          </div>

          {/* Hero Amount Banner - Color-coded by state */}
          <div
            className={`agent-tx-hero-banner ${selectedTx.statusCode === 'P' || selectedTx.status === 'Pending Cancellation'
              ? 'is-pending-cancel'
              : selectedTx.statusCode === 'C' || selectedTx.status === 'Cancelled'
                ? 'is-cancelled'
                : selectedTx.type === 'W'
                  ? 'is-payout'
                  : 'is-deposit'
              }`}
          >
            <div className="agent-tx-hero-amount">
              <span className="agent-tx-hero-sign">{selectedTx.type === 'W' ? '-' : '+'}</span>
              <span className="agent-tx-hero-val">{money(selectedTx.amount)}</span>
            </div>
            <div className="agent-tx-hero-badges">
              <span className="agent-tx-pill-type">
                {selectedTx.type === 'W' ? 'Payout Voucher' : 'Deposit Collection'}
              </span>
              <span className={`agent-mode-badge ${selectedTx.mode === 'T' ? 'mode-transfer' : 'mode-cash'}`}>
                {selectedTx.mode === 'T' ? 'Bank Transfer' : 'Cash in Hand'}
              </span>
              <span
                className={`agent-status-tag ${selectedTx.statusCode === 'P' || selectedTx.status === 'Pending Cancellation'
                  ? 'tag-pending-cancel'
                  : selectedTx.statusCode === 'C' || selectedTx.status === 'Cancelled'
                    ? 'tag-cancelled'
                    : selectedTx.isOfflinePending
                      ? 'tag-pending'
                      : 'tag-completed'
                  }`}
              >
                {selectedTx.statusCode === 'P' || selectedTx.status === 'Pending Cancellation'
                  ? 'Pending Cancellation'
                  : selectedTx.statusCode === 'C' || selectedTx.status === 'Cancelled'
                    ? 'Cancelled'
                    : selectedTx.isOfflinePending
                      ? 'Waiting to upload'
                      : 'Completed'}
              </span>
            </div>
          </div>

          {/* Details Breakdown */}
          <div className="agent-tx-details-grid">
            <div className="agent-tx-detail-row">
              <span className="agent-tx-label">Customer / Trade</span>
              <span className="agent-tx-value">
                <strong>{selectedTx.customer}</strong>
                {selectedTx.shopName && <small>{selectedTx.shopName}</small>}
              </span>
            </div>

            {(selectedTx.phone || selectedTx.address) && (
              <div className="agent-tx-detail-row">
                <span className="agent-tx-label">Contact / Location</span>
                <span className="agent-tx-value">
                  {selectedTx.phone && <span>{selectedTx.phone}</span>}
                  {selectedTx.address && (
                    googleMapsDirectionsUrl(selectedTx.location)
                      ? <small><a href={googleMapsDirectionsUrl(selectedTx.location)} target="_blank" rel="noopener noreferrer">{selectedTx.address}</a></small>
                      : <small>{selectedTx.address}</small>
                  )}
                </span>
              </div>
            )}

            <div className="agent-tx-detail-row">
              <span className="agent-tx-label">Deposit Scheme</span>
              <span className="agent-tx-value font-medium">{selectedTx.scheme}</span>
            </div>

            <div className="agent-tx-detail-row">
              <span className="agent-tx-label">Date &amp; Time</span>
              <span className="agent-tx-value">
                {selectedTx.at
                  ? formatDateTimeDDMMYYYY(selectedTx.at)
                  : '—'}
              </span>
            </div>

            <div className="agent-tx-detail-row">
              <span className="agent-tx-label">Receipt Slip</span>
              <span className="agent-tx-value mono-val">#{selectedTx.receiptNo}</span>
            </div>
          </div>

          {/* Receipt & E-Receipt Options */}
          {selectedTx.statusCode !== 'C' && selectedTx.status !== 'Cancelled' && (
            <div className="agent-tx-receipt-tools">
              <div className="agent-tx-receipt-tools-head">
                <span className="agent-tx-receipt-tools-title">Receipt &amp; Dispatch Options</span>
                <span className="agent-tx-receipt-tools-sub">Re-issue duplicate slip or send instant digital receipt</span>
              </div>

              <div className="agent-tx-receipt-btn-group">
                <button
                  type="button"
                  className="agent-btn-duplicate-receipt"
                  onClick={handleModalPrintDuplicate}
                  title="Generate and view official duplicate thermal slip"
                >
                  <img src={succPrinterIcon} alt="" width="15" height="15" />
                  <span>Generate Duplicate Receipt</span>
                </button>

                <button
                  type="button"
                  className={`agent-btn-toggle-ereceipt ${showEreceiptSection ? 'is-active' : ''}`}
                  onClick={() => setShowEreceiptSection((prev) => !prev)}
                  title="Send digital receipt via WhatsApp or SMS"
                >
                  <img src={succDigitalReceiptIcon} alt="" width="15" height="15" />
                  <span>{showEreceiptSection ? 'Hide E-Receipt' : 'Send E-Receipt'}</span>
                </button>
              </div>

              {/* E-Receipt Inline Dispatch Panel */}
              {showEreceiptSection && (
                <div className="agent-ereceipt-panel">
                  <div className="agent-ereceipt-phone-box">
                    <label className="agent-ereceipt-label" htmlFor="ereceipt-phone-input">
                      Recipient Mobile Number:
                    </label>
                    <div className="agent-ereceipt-input-row">
                      <PhoneInput id="ereceipt-phone-input" value={ereceiptPhone} onChange={setEreceiptPhone} disabled />
                    </div>
                  </div>

                  <div className="agent-ereceipt-actions">
                    <button
                      type="button"
                      className="agent-btn-share-whatsapp"
                      onClick={handleModalShareWhatsapp}
                      title="Dispatch digital receipt to customer on WhatsApp"
                    >
                      <img src={txShareWhatsappIcon} alt="" width="15" height="15" />
                      <span>Send WhatsApp</span>
                    </button>
                    <button
                      type="button"
                      className="agent-btn-share-sms"
                      onClick={handleModalSendSms}
                      title="Send SMS text e-Slip to recipient"
                    >
                      <img src={txShareSmsIcon} alt="" width="15" height="15" />
                      <span>Send SMS</span>
                    </button>
                  </div>

                  {/* Live E-Receipt Message Preview */}
                  <div className="agent-ereceipt-preview">
                    <div className="agent-ereceipt-preview-header">
                      <span>DIGITAL E-RECEIPT PREVIEW</span>
                    </div>
                    <pre className="agent-ereceipt-preview-text">{selectedTxMessagePreview}</pre>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* If Cancellation Notice applies */}
          {(selectedTx.statusCode === 'P' || selectedTx.status === 'Pending Cancellation') && (
            <div className="agent-cancellation-notice is-pending">
              <div className="agent-cancellation-notice-head">
                <span className="agent-notice-icon">⚠️</span>
                <strong>Cancellation Request Pending</strong>
              </div>
              {selectedTx.cancellationReason && (
                <p className="agent-cancellation-reason-text">
                  &ldquo;{selectedTx.cancellationReason}&rdquo;
                </p>
              )}
              <small className="agent-cancellation-notice-sub">
                Awaiting review and approval by branch bank admin. You can withdraw this request below to keep the transaction active.
              </small>
            </div>
          )}

          {(selectedTx.statusCode === 'C' || selectedTx.status === 'Cancelled') && (
            <div className="agent-cancellation-notice is-voided">
              <div className="agent-cancellation-notice-head">
                <span className="agent-notice-icon">🛑</span>
                <strong>Transaction Cancelled / Voided</strong>
              </div>
              {selectedTx.cancellationReason && (
                <p className="agent-cancellation-reason-text">
                  Reason: &ldquo;{selectedTx.cancellationReason}&rdquo;
                </p>
              )}
              <small className="agent-cancellation-notice-sub">
                This transaction has been voided and funds have been reversed.
              </small>
            </div>
          )}

          {/* Action Buttons based on status */}
          {/* 1. If Active / Completed: Option to Request Cancellation */}
          {(selectedTx.statusCode === 'A' || selectedTx.status === 'Completed') && (
            <>
              {!showCancelForm ? (
                <div className="agent-popup-actions">
                  {selectedTx.handedOver ? (
                    <p className="agent-cancellation-notice-sub">
                      Included in a handover, so it cannot be requested for cancellation.
                    </p>
                  ) : (
                    <button
                      type="button"
                      className="agent-btn-request-cancel"
                      onClick={() => setShowCancelForm(true)}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="15" y1="9" x2="9" y2="15" />
                        <line x1="9" y1="9" x2="15" y2="15" />
                      </svg>
                      <span>Request Cancellation</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="agent-btn-close-popup"
                    onClick={() => setSelectedTx(null)}
                  >
                    Close
                  </button>
                </div>
              ) : (
                <form
                  className="agent-cancel-form"
                  onSubmit={handleCancelRequestSubmit}
                >
                  <div className="agent-cancel-form-head">
                    <strong>Reason for Cancellation</strong>
                    <p>State why this collection must be voided for branch manager review.</p>
                  </div>

                  <div className="agent-modal-field">
                    <textarea
                      rows="3"
                      className="agent-textarea"
                      placeholder="e.g., Wrong amount collected, duplicate entry, vendor cancelled deposit..."
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      disabled={isSubmittingCancel}
                      autoFocus
                      required
                    />
                  </div>

                  <div className="agent-popup-actions">
                    <button
                      type="button"
                      className="agent-btn-cancel"
                      onClick={() => setShowCancelForm(false)}
                      disabled={isSubmittingCancel}
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      className="agent-btn-submit is-payout"
                      disabled={isSubmittingCancel || !cancelReason.trim()}
                    >
                      {isSubmittingCancel ? 'Submitting…' : 'Submit Cancellation'}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}

          {/* 2. If Pending Cancellation: Option to Cancel/Withdraw the Cancellation Request */}
          {(selectedTx.statusCode === 'P' || selectedTx.status === 'Pending Cancellation') && (
            <div className="agent-popup-actions">
              <button
                type="button"
                className="agent-btn-withdraw-cancel"
                onClick={handleWithdrawCancellation}
                disabled={isWithdrawingCancel}
                title="Withdraw this cancellation request and keep the transaction active"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="1 4 1 10 7 10" />
                  <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                </svg>
                <span>{isWithdrawingCancel ? 'Withdrawing…' : 'Cancel Cancellation Request'}</span>
              </button>
              <button
                type="button"
                className="agent-btn-close-popup"
                onClick={() => setSelectedTx(null)}
                disabled={isWithdrawingCancel}
              >
                Close
              </button>
            </div>
          )}

          {/* 3. If Cancelled or not uploaded yet: Only Close */}
          {(selectedTx.statusCode === 'C' || selectedTx.status === 'Cancelled' || selectedTx.isOfflinePending) && (
            <div className="agent-popup-actions">
              <button
                type="button"
                className="agent-btn-close-popup w-full"
                onClick={() => setSelectedTx(null)}
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  if (duplicateReceiptTx) {
    const cust = homeData?.customers?.find((c) => c._id === duplicateReceiptTx.customerId)
    return (
      <AgentTransactionConfirmationPage
        transaction={duplicateReceiptTx}
        customer={
          cust || {
            name: duplicateReceiptTx.customer,
            phone: duplicateReceiptTx.phone,
            shopName: duplicateReceiptTx.shopName,
            address: duplicateReceiptTx.address,
            accountNo: duplicateReceiptTx.accountNo || '—',
          }
        }
        scheme={{ name: duplicateReceiptTx.scheme || '—' }}
        agent={homeData?.agent}
        user={user}
        isDuplicate={true}
        onNavigateHome={() => {
          setDuplicateReceiptTx(null)
          setSelectedTx(null)
        }}
        onNewTransaction={() => {
          setDuplicateReceiptTx(null)
          setSelectedTx(null)
          setActiveTab('transact')
        }}
        onNavigateRoutes={() => {
          setDuplicateReceiptTx(null)
          setSelectedTx(null)
          setActiveTab('routes')
        }}
        onNavigateLedger={() => {
          setDuplicateReceiptTx(null)
          setSelectedTx(null)
          setActiveTab('ledger')
        }}
        onNavigateCustomers={() => {
          setDuplicateReceiptTx(null)
          setSelectedTx(null)
          setActiveTab('customers')
        }}
      />
    )
  }

  if (activeTab === 'customers') {
    return (
      <AgentCustomersPage
        user={user}
        agent={homeData?.agent}
        onNavigateHome={() => {
          setActiveTab('home')
          reloadHomeData()
        }}
        onNavigateTransact={(custId) => {
          setSelectedCustomerId(custId || '')
          setTransactType('D')
          setActiveTab('transact')
        }}
        onNavigateOnboard={() => {
          setActiveTab('onboard')
        }}
        onNavigateRoutes={() => {
          setActiveTab('routes')
        }}
        onNavigateLedger={() => {
          setActiveTab('ledger')
        }}
        onTransactionSuccess={() => {
          reloadHomeData()
        }}
      />
    )
  }

  if (activeTab === 'onboard') {
    return (
      <AgentCustomerOnboardingPage
        user={user}
        onNavigateHome={() => {
          setActiveTab('home')
          reloadHomeData()
        }}
        onNavigateTransact={() => {
          setSelectedCustomerId('')
          setTransactType('D')
          setActiveTab('transact')
        }}
        onNavigateCustomers={() => {
          setActiveTab('customers')
        }}
        onNavigateRoutes={() => {
          setActiveTab('routes')
        }}
        onNavigateLedger={() => {
          setActiveTab('ledger')
        }}
        onTransactionSuccess={() => {
          reloadHomeData()
        }}
      />
    )
  }

  if (activeTab === 'routes') {
    return (
      <AgentCollectionRoutePage
        user={user}
        onNavigateHome={() => {
          setActiveTab('home')
          reloadHomeData()
        }}
        onNavigateTransact={() => {
          setSelectedCustomerId('')
          setTransactType('D')
          setActiveTab('transact')
        }}
        onNavigateCustomers={() => setActiveTab('customers')}
        onNavigateLedger={() => setActiveTab('ledger')}
      />
    )
  }

  if (activeTab === 'transact') {
    return (
      <AgentTransactionPage
        user={user}
        initialCustomerId={selectedCustomerId}
        initialType={transactType}
        initialMode="C"
        onNavigateHome={() => {
          setActiveTab('home')
          reloadHomeData()
        }}
        onNavigateCustomers={() => {
          setActiveTab('customers')
        }}
        onNavigateRoutes={() => {
          setActiveTab('routes')
        }}
        onNavigateLedger={() => {
          setActiveTab('ledger')
        }}
        onTransactionSuccess={() => {
          reloadHomeData()
        }}
      />
    )
  }

  if (activeTab === 'ledger') {
    return (
      <>
        <AgentLedgerPage
          user={user}
          agent={homeData?.agent}
          onNavigateHome={() => {
            setActiveTab('home')
            reloadHomeData()
          }}
          onNavigateTransact={() => {
            setSelectedCustomerId('')
            setTransactType('D')
            setActiveTab('transact')
          }}
          onNavigateCustomers={() => {
            setActiveTab('customers')
          }}
          onNavigateRoutes={() => {
            setActiveTab('routes')
          }}
          onSelectTransaction={(tx) => setSelectedTx(tx)}
        />
        {renderTransactionModal()}
      </>
    )
  }

  const closeHandoverPopup = () => {
    setActiveTab('home')
    reloadHomeData()
  }

  const netText = `${(today?.net ?? 0) >= 0 ? '+' : '-'}₹${Math.abs(today?.net ?? 0).toLocaleString('en-IN')}`
  return (
    <div className="agent-shell" data-node-id="4:1673">
      {/* Mobile-constrained Application Container */}
      <div className="agent-container" data-node-id="4:1674">
        {/* Top Header */}
        <AgentHeader
          subtitle="Dashboard"
          user={user}
          agent={homeData?.agent}
          onLoggedOut={onLoggedOut}
        />

        {/* Scrollable Content Body */}
        <main className="agent-main" data-node-id="4:1675">
          {error && (
            <div className="agent-empty-queue" style={{ color: '#ef4444' }} role="alert">
              {error}
            </div>
          )}

          {homeData?._offlineCachedAt && (
            <div className="agent-empty-queue" role="status">
              No network. Showing the copy saved {formatDateTimeDDMMYYYY(homeData._offlineCachedAt)}.
            </div>
          )}

          {isLoading && !homeData ? (
            <div className="agent-loading-state">
              <Loader />
            </div>
          ) : (
            <>
              {/* 1. Cash Hold Limit Risk Tracker Card */}
              <section className="agent-card cash-limit-card" data-node-id="4:1706">
                <div className="agent-card-top" data-node-id="4:1707">
                  <div className="agent-card-title-group" data-node-id="4:1708">
                    <div className="agent-limit-icon" data-node-id="4:1709">
                      <img src={cashLimitIcon} alt="" width="13.33" height="16.67" />
                    </div>
                    <h2 className="agent-card-title" data-node-id="4:1712">Cash Hold Limit</h2>
                  </div>
                  <div className="agent-grace-badge" data-node-id="4:1714">
                    Day {hold?.dayNumber ?? 0} of {hold?.holdingDays ?? 0} {hold?.holdingDays === 1 ? 'Day' : 'Days'} Max
                  </div>
                </div>

                <div className="agent-stat-split" data-node-id="4:1715">
                  <div className="agent-stat-col" data-node-id="4:1716">
                    <span className="agent-stat-caption" data-node-id="4:1718">CASH IN HAND</span>
                    <span className="agent-stat-primary" data-node-id="4:1719">{money(hold?.held)}</span>
                  </div>
                  <div className="agent-stat-col text-right" data-node-id="4:1720">
                    <span className="agent-stat-caption" data-node-id="4:1722">LIMIT</span>
                    <span className="agent-stat-secondary" data-node-id="4:1723">{money(hold?.limit)}</span>
                  </div>
                </div>

                <div className="agent-progress-box" data-node-id="4:1724">
                  <div className="agent-progress-track" data-node-id="4:1725">
                    <div
                      className="agent-progress-fill"
                      style={{ width: `${barWidth}%` }}
                      data-node-id="4:1726"
                    />
                  </div>
                  <div className="agent-progress-info" data-node-id="4:1727">
                    <span data-node-id="4:1729">
                      Current Utilization:{' '}
                      <strong className={utilization >= 85 ? 'text-red' : 'text-amber'}>
                        {utilization.toFixed(1)}%
                      </strong>
                    </span>
                    <span data-node-id="4:1731">Remaining: {money(hold?.remaining)}</span>
                  </div>
                </div>
              </section>

              {/* 2. Today's Financial Overview Cards */}
              <section className="agent-kpi-row" data-node-id="4:1742">
                <div className="agent-kpi-card" data-node-id="4:1743">
                  <div className="agent-kpi-head" data-node-id="4:1744">
                    <img src={collectedIcon} alt="" width="10.67" height="10.67" data-node-id="4:1745" />
                    <span className="agent-kpi-label text-emerald" data-node-id="4:1748">Collected</span>
                  </div>
                  <span className="agent-kpi-val" style={{ '--len': moneyShort(today?.collected).length }} data-node-id="4:1752">{moneyShort(today?.collected)}</span>
                </div>

                <div className="agent-kpi-card" data-node-id="4:1754">
                  <div className="agent-kpi-head" data-node-id="4:1755">
                    <img src={payoutsIcon} alt="" width="10.67" height="10.67" data-node-id="4:1756" />
                    <span className="agent-kpi-label text-red" data-node-id="4:1759">Payouts</span>
                  </div>
                  <span className="agent-kpi-val" style={{ '--len': moneyShort(today?.payouts).length }} data-node-id="4:1763">{moneyShort(today?.payouts)}</span>
                </div>

                <div className="agent-kpi-card" data-node-id="4:1765">
                  <div className="agent-kpi-head" data-node-id="4:1766">
                    <img src={cashInHandIcon} alt="" width="12.67" height="12" data-node-id="4:1767" />
                    <span className="agent-kpi-label text-indigo" data-node-id="4:1770">Net Bal</span>
                  </div>
                  <span className={`agent-kpi-val ${(today?.net ?? 0) >= 0 ? 'text-emerald' : 'text-red'}`} style={{ '--len': netText.length }} data-node-id="4:1774">
                    {netText}
                  </span>
                </div>
              </section>

              {/* 3. Quick Field Operation Actions */}
              <section className="agent-card instant-ops-card" data-node-id="4:1777">
                <div className="agent-card-top" data-node-id="4:1778">
                  <h2 className="agent-card-title" data-node-id="4:1780">Instant Operations</h2>
                  <span className="agent-hint" data-node-id="4:1782">Tap to Launch</span>
                </div>

                <div className="agent-actions-row" data-node-id="4:1783">
                  <button
                    type="button"
                    className="agent-action-btn"
                    onClick={() => handleAction('qr')}
                    disabled={!hasCustomers}
                    data-node-id="4:1784"
                  >
                    <div className="agent-action-icon-bg bg-orange" data-node-id="4:1786">
                      <img src={scanQrIcon} alt="" width="16.67" height="16.67" data-node-id="4:1787" />
                    </div>
                    <span className="agent-action-label" data-node-id="4:1790">Scan QR</span>
                  </button>

                  <button
                    type="button"
                    className="agent-action-btn"
                    onClick={() => handleAction('transact')}
                    disabled={!hasCustomers}
                    data-node-id="4:1791"
                  >
                    <div className="agent-action-icon-bg bg-emerald" data-node-id="4:1793">
                      <img src={transactActionIcon} alt="" width="18" height="14" data-node-id="4:1794" />
                    </div>
                    <span className="agent-action-label" data-node-id="4:1797">
                      Transact
                    </span>
                  </button>

                  <button
                    type="button"
                    className="agent-action-btn"
                    onClick={() => handleAction('print')}
                    disabled={!todayTransactions.length && !homeData?.lastTransaction}
                    data-node-id="4:1805"
                  >
                    <div className="agent-action-icon-bg bg-slate" data-node-id="4:1807">
                      <img src={printSlipIcon} alt="" width="15" height="16.67" data-node-id="4:1808" />
                    </div>
                    <span className="agent-action-label" data-node-id="4:1811">
                      Last<br />Slip
                    </span>
                  </button>

                  <button
                    type="button"
                    className="agent-action-btn"
                    onClick={() => handleAction('handover')}
                    disabled={!canHandover(hasCustomers, hold?.held)}
                    data-node-id="4:1812"
                  >
                    <div className="agent-action-icon-bg bg-navy" data-node-id="4:1814">
                      <img src={handoverIcon} alt="" width="15" height="15" data-node-id="4:1815" />
                    </div>
                    <span className="agent-action-label" data-node-id="4:1818">Handover</span>
                  </button>
                </div>
              </section>

              {/* 4. Transactions Occurred Today (Last Entry First) */}
              <section className="agent-card route-queue-card" data-node-id="4:1820">
                <div className="agent-card-top" data-node-id="4:1821">
                  <div>
                    <div className="agent-title-with-action">
                      <h2 className="agent-card-title" data-node-id="4:1824">
                        Today's Transactions
                      </h2>
                      <button
                        type="button"
                        className="agent-refresh-btn"
                        onClick={handleRefresh}
                        disabled={isRefreshing}
                        title="Reload live transactions"
                      >
                        <svg
                          className={`agent-refresh-icon ${isRefreshing ? 'is-spinning' : ''}`}
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="23 4 23 10 17 10" />
                          <polyline points="1 20 1 14 7 14" />
                          <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                        </svg>
                        <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
                      </button>
                    </div>
                    <p className="agent-card-subtitle" data-node-id="4:1826">
                      {`Today's collections • ${todayCount} transaction${todayCount === 1 ? '' : 's'}`}
                    </p>
                  </div>

                  <span className="agent-section-badge">
                    {todayCount} Today
                  </span>
                </div>

                <div className="agent-vendor-list" data-node-id="4:1831">
                  {todayTransactions.length === 0 ? (
                    <div className="agent-empty-queue">
                      {homeData && !hasCustomers ? 'No transactions yet. Onboard a customer to start collecting.' : 'No transactions recorded yet today. Tap Transact to record a collection.'}
                    </div>
                  ) : (
                    todayTransactions.map((item, index) => {
                      const isDeposit = item.type === 'D'
                      const isCompleted = item.statusCode === 'A' || item.status === 'Completed'
                      const isPendingCancel = item.statusCode === 'P' || item.status === 'Pending Cancellation'
                      const isCancelled = item.statusCode === 'C' || item.status === 'Cancelled'

                      const itemRowClass = isPendingCancel
                        ? 'status-pending-cancel'
                        : isCancelled
                          ? 'status-cancelled'
                          : 'status-completed'

                      const iconBg = isPendingCancel
                        ? 'bg-orange-light'
                        : isCancelled
                          ? 'bg-red-light'
                          : isDeposit
                            ? 'bg-emerald-light'
                            : 'bg-peach'

                      const iconSrc = isPendingCancel
                        ? storeNextIcon
                        : isCancelled
                          ? payoutIcon
                          : isDeposit
                            ? storeCheckIcon
                            : payoutIcon

                      const schemeTagClass =
                        item.scheme?.includes('RD')
                          ? 'tag-cyan'
                          : item.scheme?.includes('Savings')
                            ? 'tag-teal'
                            : 'tag-purple'

                      const amountClass = isCancelled
                        ? 'text-cancelled'
                        : isPendingCancel
                          ? 'text-orange'
                          : !isDeposit
                            ? 'text-rust'
                            : 'text-emerald'

                      return (
                        <div
                          key={item._id || `tx-${index}`}
                          className={`agent-vendor-item is-clickable ${itemRowClass}`}
                          onClick={() => {
                            setSelectedTx(item)
                            const cust = homeData?.customers?.find((c) => c._id === item.customerId)
                            setEreceiptPhone(normalizePhoneDigits(item.phone || cust?.phone || ''))
                            setShowEreceiptSection(false)
                            setShowCancelForm(false)
                            setCancelReason('')
                          }}
                          data-node-id={`tx-${index}`}
                          title="Click to view transaction details & options"
                        >
                          <div className="agent-vendor-left">
                            <div className={`agent-vendor-icon-bg ${iconBg}`}>
                              <img src={iconSrc} alt="" width="15" height="15" />
                            </div>
                            <div className="agent-vendor-details">
                              <div className="agent-vendor-name-row">
                                <span className={`agent-vendor-name ${isCancelled ? 'name-cancelled' : ''}`}>{item.customer}</span>
                                {item.shopName && <small className="agent-vendor-shop">({item.shopName})</small>}
                              </div>
                              <div className="agent-vendor-tags">
                                <span className={`agent-scheme-tag ${schemeTagClass}`}>
                                  {item.scheme}
                                </span>
                                <span className={`agent-mode-badge ${item.mode === 'T' ? 'mode-transfer' : 'mode-cash'}`}>
                                  {item.mode === 'T' ? 'Transfer' : 'Cash'}
                                </span>
                              </div>
                            </div>
                          </div>
                          <div className="agent-vendor-right">
                            <span className={`agent-vendor-amount ${amountClass}`}>
                              {isDeposit ? '+' : '-'}{money(item.amount)}
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              {/* Hide Completed status badge on agent home page as requested */}
                              {!isCompleted && (
                                <span
                                  className={`agent-status-tag ${isPendingCancel
                                    ? 'tag-pending-cancel'
                                    : isCancelled
                                      ? 'tag-cancelled'
                                      : 'tag-pending'
                                    }`}
                                >
                                  {isPendingCancel ? 'Pending' : isCancelled ? 'Cancelled' : item.status}
                                </span>
                              )}
                              {(item.transactTime || item.at) && (
                                <span className="agent-vendor-time">{(item.earlierDay ? formatDateTimeDDMMYYYY : formatTime)(item.transactTime || item.at)}</span>
                              )}
                            </div>
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </section>
            </>
          )}
        </main>

        {/* Fixed Bottom Navigation */}
        <AgentBottomNav
          activeTab={activeTab}
          onNavigateHome={() => setActiveTab('home')}
          onNavigateTransact={() => {
            setSelectedCustomerId('')
            setTransactType('D')
            setActiveTab('transact')
          }}
          onNavigateCustomers={() => setActiveTab('customers')}
          onNavigateRoutes={() => setActiveTab('routes')}
          onNavigateLedger={() => setActiveTab('ledger')}
        />
      </div>

      {/* Transaction Details & Cancellation Action Popup Menu */}
      {renderTransactionModal()}

      {/* Cash Handover popup, shown over the home screen */}
      {activeTab === 'handover' && (
        <div className="agent-cust-modal-backdrop is-report-print" onClick={closeHandoverPopup}>
          <div
            className="agent-report-modal-card"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Cash Handover"
          >
            <div className="report-modal-header">
              <h3 className="modal-title">Cash Handover</h3>
              <button type="button" className="modal-close-btn" onClick={closeHandoverPopup} aria-label="Close handover">
                ✕
              </button>
            </div>
            <div className="report-modal-body">
              <AgentHandoverPage
                popup
                user={user}
                agent={homeData?.agent}
                onNavigateHome={closeHandoverPopup}
                onLoggedOut={onLoggedOut}
              />
            </div>
          </div>
        </div>
      )}

      {/* Camera QR Scanner Modal */}
      <QrScannerModal
        isOpen={isQrScannerOpen}
        onClose={() => setIsQrScannerOpen(false)}
        onScanSuccess={handleQrDecoded}
      />
    </div>
  )
}
