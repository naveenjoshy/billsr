import { useState, useEffect, useMemo } from 'react'
import { getAgentLedger } from '../services/agentService'
import { useToast } from '../context/ToastContext'
import './AgentLedgerPage.css'

// Icons
import succPrinterIcon from '../assets/agent/succ-printer.svg'
import navHomeIcon from '../assets/agent/nav-home.svg'
import navTransactIcon from '../assets/agent/nav-transact.svg'
import navCustomersIcon from '../assets/agent/nav-customers.svg'
import navOnboardIcon from '../assets/agent/nav-onboard.svg'
import navLedgerIcon from '../assets/agent/nav-ledger.svg'

const money = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

const formatTimeOnly = (d) => {
  if (!d) return '--:--'
  const dt = new Date(d)
  if (Number.isNaN(dt.getTime())) return '--:--'
  return dt.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })
}

const formatDateLabel = (dateStr) => {
  if (!dateStr) return ''
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return dt.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

const EMPTY_TRANSACTIONS = []

export default function AgentLedgerPage({
  user,
  agent,
  onNavigateHome,
  onNavigateTransact,
  onNavigateCustomers,
  onNavigateOnboard,
  onSelectTransaction,
}) {
  const { toast } = useToast()

  // Current local date in YYYY-MM-DD
  const todayStr = useMemo(() => {
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }, [])

  const [selectedDate, setSelectedDate] = useState(todayStr)
  const [ledgerData, setLedgerData] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    let isCancelled = false

    getAgentLedger(selectedDate)
      .then((data) => {
        if (!isCancelled) {
          setLedgerData(data)
          setIsLoading(false)
        }
      })
      .catch((err) => {
        if (!isCancelled) {
          const msg = err instanceof Error ? err.message : 'Unable to load daily ledger.'
          setError(msg)
          toast.error(msg, 'Ledger Error')
          setIsLoading(false)
        }
      })

    return () => {
      isCancelled = true
    }
  }, [selectedDate, toast])

  // Shift date handler
  const handleShiftDate = (deltaDays) => {
    const [y, m, d] = selectedDate.split('-').map(Number)
    const dt = new Date(y, m - 1, d)
    dt.setDate(dt.getDate() + deltaDays)
    const pad = (n) => String(n).padStart(2, '0')
    const nextStr = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`
    if (nextStr > todayStr) return
    setIsLoading(true)
    setError(null)
    setSelectedDate(nextStr)
  }

  const handleSelectDate = (newDate) => {
    setIsLoading(true)
    setError(null)
    setSelectedDate(newDate)
  }

  // Print slip handler
  const handlePrint = () => {
    window.print()
    toast.success(
      `Daily Ledger slip for ${formatDateLabel(selectedDate)} dispatched to printer.`,
      'Thermal Printer',
      2400,
    )
  }

  const transactions = ledgerData?.transactions || EMPTY_TRANSACTIONS
  const summary = ledgerData?.summary || {
    receipts: { cash: 0, transfer: 0, total: 0, count: 0, cashCount: 0, transferCount: 0 },
    payments: { cash: 0, transfer: 0, total: 0, count: 0, cashCount: 0, transferCount: 0 },
    cashBalanceAtHand: 0,
    currentHeldCash: 0,
    totalTransactions: 0,
  }

  // Group transactions by Mode (Cash vs Transfer) and separate Cancelled Receipts
  const groupedTransactions = useMemo(() => {
    const cashList = []
    const transferList = []
    const cancelledList = []

    let cashReceipts = 0
    let cashReceiptCount = 0
    let cashPayments = 0
    let cashPaymentCount = 0

    let transferReceipts = 0
    let transferReceiptCount = 0
    let transferPayments = 0
    let transferPaymentCount = 0

    let cancelledReceipts = 0
    let cancelledReceiptCount = 0
    let cancelledPayments = 0
    let cancelledPaymentCount = 0

    transactions.forEach((tx) => {
      const isCancelled = tx.statusCode === 'C' || tx.status === 'Cancelled'
      const isDeposit = (tx.type || 'D') === 'D'
      const amt = Number(tx.amount || 0)

      if (isCancelled) {
        cancelledList.push(tx)
        if (isDeposit) {
          cancelledReceipts += amt
          cancelledReceiptCount += 1
        } else {
          cancelledPayments += amt
          cancelledPaymentCount += 1
        }
      } else {
        const isCash = (tx.mode || 'C') === 'C'
        if (isCash) {
          cashList.push(tx)
          if (isDeposit) {
            cashReceipts += amt
            cashReceiptCount += 1
          } else {
            cashPayments += amt
            cashPaymentCount += 1
          }
        } else {
          transferList.push(tx)
          if (isDeposit) {
            transferReceipts += amt
            transferReceiptCount += 1
          } else {
            transferPayments += amt
            transferPaymentCount += 1
          }
        }
      }
    })

    return {
      cash: {
        items: cashList,
        receipts: cashReceipts,
        receiptCount: cashReceiptCount,
        payments: cashPayments,
        paymentCount: cashPaymentCount,
        net: cashReceipts - cashPayments,
        totalCount: cashList.length,
      },
      transfer: {
        items: transferList,
        receipts: transferReceipts,
        receiptCount: transferReceiptCount,
        payments: transferPayments,
        paymentCount: transferPaymentCount,
        net: transferReceipts - transferPayments,
        totalCount: transferList.length,
      },
      cancelled: {
        items: cancelledList,
        receipts: cancelledReceipts,
        receiptCount: cancelledReceiptCount,
        payments: cancelledPayments,
        paymentCount: cancelledPaymentCount,
        total: cancelledReceipts + cancelledPayments,
        totalCount: cancelledList.length,
      },
    }
  }, [transactions])

  const agentName = ledgerData?.agent?.name || agent?.name || user?.name || 'Collection Agent'
  const agentId = ledgerData?.agent?.userID || agent?.userID || user?.userID || 'AGT-1021'
  const bankName =
    ledgerData?.bank?.name || agent?.bankName || 'Devicolam Taluk Agrl & Rural Development Bank'
  const isToday = selectedDate === todayStr

  return (
    <div className="agent-ledger-shell">
      <div className="agent-ledger-container">
        {/* Top Header */}
        <header className="agent-ledger-header">
          <div className="agent-ledger-header-left">
            <button
              type="button"
              className="agent-ledger-back-btn"
              onClick={onNavigateHome}
              aria-label="Back to Agent Home"
              title="Return to Home Dashboard"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>

            <div className="agent-ledger-brand">
              <div className="agent-ledger-brand-mark">
                <span>B</span>
              </div>
              <div className="agent-ledger-brand-titles">
                <div className="agent-ledger-brand-row">
                  <span className="agent-ledger-brand-name">Billsr</span>
                  <span className="agent-ledger-role-pill">AGENT</span>
                </div>
                <span className="agent-ledger-brand-sub">Daily Ledger</span>
              </div>
            </div>
          </div>

          <div className="agent-ledger-agent-pill">
            <span className="agent-ledger-agent-name">{agentName}</span>
            <span className="agent-ledger-agent-id">ID: {agentId}</span>
          </div>
        </header>

        {/* Scrollable Main Content */}
        <main className="agent-ledger-main">
          {/* Top Control Bar: Title, Date Selector & Print Button */}
          <section className="agent-ledger-topbar-card">
            <div className="agent-ledger-topbar-head">
              <div className="agent-ledger-title-group">
                <h1>Daily Transaction Ledger</h1>
                <p>{bankName}</p>
              </div>

              {/* Print Button at top */}
              <button
                type="button"
                className="agent-ledger-print-action-btn"
                onClick={handlePrint}
                title="Print 58mm ESC/POS Thermal Daily Ledger Slip"
              >
                <img src={succPrinterIcon} alt="" width="16" height="16" />
                <span>Print Slip</span>
              </button>
            </div>

            {/* Date Selector Ribbon */}
            <div className="agent-ledger-date-picker-bar">
              <button
                type="button"
                className="agent-ledger-date-nav-btn"
                onClick={() => handleShiftDate(-1)}
                title="Previous Day"
                aria-label="Previous Day"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>

              <div className="agent-ledger-date-input-wrap">
                <input
                  type="date"
                  className="agent-ledger-date-input"
                  value={selectedDate}
                  max={todayStr}
                  onChange={(e) => handleSelectDate(e.target.value)}
                  aria-label="Select Date for Daily Ledger"
                />

                {!isToday ? (
                  <button
                    type="button"
                    className="agent-ledger-today-chip"
                    onClick={() => handleSelectDate(todayStr)}
                    title="Jump to Today"
                  >
                    Today
                  </button>
                ) : (
                  <span className="agent-ledger-today-chip">Today</span>
                )}
              </div>

              <button
                type="button"
                className="agent-ledger-date-nav-btn"
                onClick={() => handleShiftDate(1)}
                disabled={isToday}
                title="Next Day"
                aria-label="Next Day"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            </div>
          </section>

          {/* Error Message */}
          {error && (
            <div className="agent-empty-queue" style={{ color: '#ef4444' }} role="alert">
              {error}
            </div>
          )}

          {/* Quick Metrics Bento Grid */}
          <section className="agent-ledger-kpis-grid">
            {/* Total Receipts */}
            <div className="agent-ledger-kpi-card">
              <div className="agent-ledger-kpi-head">
                <span className="agent-ledger-kpi-label">Total Receipts</span>
                <span className="agent-ledger-kpi-badge is-green">Deposits</span>
              </div>
              <span className="agent-ledger-kpi-val text-emerald">
                {money(summary.receipts?.total)}
              </span>
              <div className="agent-ledger-kpi-sublines">
                <span>Cash: {money(summary.receipts?.cash)}</span>
                <span>Transfer: {money(summary.receipts?.transfer)}</span>
              </div>
            </div>

            {/* Total Payments */}
            <div className="agent-ledger-kpi-card">
              <div className="agent-ledger-kpi-head">
                <span className="agent-ledger-kpi-label">Total Payments</span>
                <span className="agent-ledger-kpi-badge is-navy">Payouts</span>
              </div>
              <span className="agent-ledger-kpi-val text-navy">
                {money(summary.payments?.total)}
              </span>
              <div className="agent-ledger-kpi-sublines">
                <span>Cash: {money(summary.payments?.cash)}</span>
                <span>Transfer: {money(summary.payments?.transfer)}</span>
              </div>
            </div>

            {/* Cash Balance at Hand */}
            <div className="agent-ledger-kpi-card is-wide">
              <div className="agent-ledger-kpi-head">
                <span className="agent-ledger-kpi-label">Cash Balance at Hand</span>
                <span className="agent-ledger-kpi-badge is-green">Day Net Cash</span>
              </div>
              <span className="agent-ledger-kpi-val text-emerald">
                {money(summary.cashBalanceAtHand)}
              </span>
              <div className="agent-ledger-kpi-sublines">
                <span>Receipts Cash: {money(summary.receipts?.cash)}</span>
                <span>Payments Cash: -{money(summary.payments?.cash)}</span>
              </div>
            </div>
          </section>

          {/* Transactions Stream for the Selected Day: Grouped by Mode & Cancelled Receipts */}
          <section className="agent-ledger-section-card">
            <div className="agent-ledger-section-head">
              <span className="agent-ledger-section-title">
                Transactions • {formatDateLabel(selectedDate)}
              </span>
              <div className="agent-ledger-head-badges">
                <span className="agent-ledger-section-count">
                  {transactions.length} Records
                </span>
                {groupedTransactions.cancelled.totalCount > 0 && (
                  <span className="agent-ledger-section-count is-cancelled-count">
                    {groupedTransactions.cancelled.totalCount} Cancelled
                  </span>
                )}
              </div>
            </div>

            {isLoading ? (
              <div className="agent-loading-state" role="status">
                <div className="agent-spinner" />
                <span>Loading daily transactions...</span>
              </div>
            ) : transactions.length === 0 ? (
              <div className="agent-ledger-empty-state">
                <span className="agent-ledger-empty-icon">📅</span>
                <p>No transactions recorded for {formatDateLabel(selectedDate)}.</p>
                <span className="agent-ledger-empty-sub">
                  Select another date above or record new collections in Transact.
                </span>
              </div>
            ) : (
              <div className="agent-ledger-groups-container">
                {/* 1. Cash Transactions Group */}
                {groupedTransactions.cash.items.length > 0 ? (
                  <div className="agent-ledger-mode-group">
                    <div className="agent-ledger-mode-head">
                      <div className="agent-ledger-mode-title-wrap">
                        <span className="agent-ledger-mode-heading">Cash Transactions</span>
                      </div>
                      <span className="agent-ledger-group-count">
                        {groupedTransactions.cash.totalCount} {groupedTransactions.cash.totalCount === 1 ? 'record' : 'records'}
                      </span>
                    </div>

                    <div className="agent-ledger-tx-list">
                      {groupedTransactions.cash.items.map((tx) => {
                        const isDeposit = (tx.type || 'D') === 'D'
                        const isPending = tx.statusCode === 'P' || tx.status === 'Pending Cancellation'

                        return (
                          <div
                            key={tx._id}
                            className={`agent-ledger-tx-item ${isPending ? 'is-pending-cancel' : ''}`}
                            onClick={() => onSelectTransaction && onSelectTransaction(tx)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                onSelectTransaction && onSelectTransaction(tx)
                              }
                            }}
                            title="Click to view transaction details"
                            role="button"
                            tabIndex={0}
                          >
                            <div className="agent-ledger-tx-left">
                              <div className="agent-ledger-tx-time-row">
                                <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                                <span className="agent-ledger-tx-ref">#{tx.receiptNo}</span>
                              </div>
                              <div className="agent-ledger-tx-cust-name">
                                {tx.customer}
                                {tx.shopName ? ` • ${tx.shopName}` : ''}
                              </div>
                              <div className="agent-ledger-tx-meta-row">
                                <span className={`agent-ledger-badge ${isDeposit ? 'type-deposit' : 'type-payout'}`}>
                                  {isDeposit ? 'DEP' : 'WDL'}
                                </span>
                                <span className="agent-ledger-badge mode-cash">
                                  Cash [C]
                                </span>
                                {isPending && (
                                  <span className="agent-ledger-badge status-pending">
                                    PENDING CANCEL
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="agent-ledger-tx-right">
                              <span className={`agent-ledger-tx-amount ${isDeposit ? 'is-deposit' : 'is-payout'}`}>
                                {isDeposit ? '+' : '-'}
                                {money(tx.amount)}
                              </span>
                              <span className="agent-ledger-tx-scheme-tag">
                                {tx.scheme?.slice(0, 16)}
                              </span>
                            </div>
                          </div>
                        )
                      })}
                    </div>

                    {/* Cash Subtotals Bar */}
                    <div className="agent-ledger-group-subtotal-bar">
                      <div className="agent-ledger-subtotal-col">
                        <span className="subtotal-label">Cash Receipts ({groupedTransactions.cash.receiptCount})</span>
                        <span className="subtotal-val text-emerald">+{money(groupedTransactions.cash.receipts)}</span>
                      </div>
                      {groupedTransactions.cash.paymentCount > 0 && (
                        <div className="agent-ledger-subtotal-col">
                          <span className="subtotal-label">Cash Payments ({groupedTransactions.cash.paymentCount})</span>
                          <span className="subtotal-val text-rose">-{money(groupedTransactions.cash.payments)}</span>
                        </div>
                      )}
                      <div className="agent-ledger-subtotal-col is-net">
                        <span className="subtotal-label">Net Cash Total</span>
                        <span className="subtotal-val text-emerald">{money(groupedTransactions.cash.net)}</span>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* 2. Transfer Transactions Group */}
                {groupedTransactions.transfer.items.length > 0 ? (
                  <div className="agent-ledger-mode-group">
                    <div className="agent-ledger-mode-head">
                      <div className="agent-ledger-mode-title-wrap">
                        <span className="agent-ledger-mode-pill mode-transfer">T</span>
                        <span className="agent-ledger-mode-heading">Transfer Transactions</span>
                      </div>
                      <span className="agent-ledger-group-count">
                        {groupedTransactions.transfer.totalCount} {groupedTransactions.transfer.totalCount === 1 ? 'record' : 'records'}
                      </span>
                    </div>

                    <div className="agent-ledger-tx-list">
                      {groupedTransactions.transfer.items.map((tx) => {
                        const isDeposit = (tx.type || 'D') === 'D'
                        const isPending = tx.statusCode === 'P' || tx.status === 'Pending Cancellation'

                        return (
                          <div
                            key={tx._id}
                            className={`agent-ledger-tx-item ${isPending ? 'is-pending-cancel' : ''}`}
                            onClick={() => onSelectTransaction && onSelectTransaction(tx)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                onSelectTransaction && onSelectTransaction(tx)
                              }
                            }}
                            title="Click to view transaction details"
                            role="button"
                            tabIndex={0}
                          >
                            <div className="agent-ledger-tx-left">
                              <div className="agent-ledger-tx-time-row">
                                <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                                <span className="agent-ledger-tx-ref">#{tx.receiptNo}</span>
                              </div>
                              <div className="agent-ledger-tx-cust-name">
                                {tx.customer}
                                {tx.shopName ? ` • ${tx.shopName}` : ''}
                              </div>
                              <div className="agent-ledger-tx-meta-row">
                                <span className={`agent-ledger-badge ${isDeposit ? 'type-deposit' : 'type-payout'}`}>
                                  {isDeposit ? 'DEP' : 'WDL'}
                                </span>
                                <span className="agent-ledger-badge mode-transfer">
                                  Transfer [T]
                                </span>
                                {isPending && (
                                  <span className="agent-ledger-badge status-pending">
                                    PENDING CANCEL
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="agent-ledger-tx-right">
                              <span className={`agent-ledger-tx-amount ${isDeposit ? 'is-deposit' : 'is-payout'}`}>
                                {isDeposit ? '+' : '-'}
                                {money(tx.amount)}
                              </span>
                              <span className="agent-ledger-tx-scheme-tag">
                                {tx.scheme?.slice(0, 16)}
                              </span>
                            </div>
                          </div>
                        )
                      })}
                    </div>

                    {/* Transfer Subtotals Bar */}
                    <div className="agent-ledger-group-subtotal-bar">
                      <div className="agent-ledger-subtotal-col">
                        <span className="subtotal-label">Transfer Receipts ({groupedTransactions.transfer.receiptCount})</span>
                        <span className="subtotal-val text-blue">+{money(groupedTransactions.transfer.receipts)}</span>
                      </div>
                      {groupedTransactions.transfer.paymentCount > 0 && (
                        <div className="agent-ledger-subtotal-col">
                          <span className="subtotal-label">Transfer Payments ({groupedTransactions.transfer.paymentCount})</span>
                          <span className="subtotal-val text-rose">-{money(groupedTransactions.transfer.payments)}</span>
                        </div>
                      )}
                      <div className="agent-ledger-subtotal-col is-net">
                        <span className="subtotal-label">Net Transfer Total</span>
                        <span className="subtotal-val text-blue">{money(groupedTransactions.transfer.net)}</span>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* 3. Cancelled Receipts Section */}
                <div className={`agent-ledger-cancelled-section ${groupedTransactions.cancelled.items.length === 0 ? 'is-empty' : ''}`}>
                  <div className="agent-ledger-cancelled-head">
                    <div className="agent-ledger-cancelled-title-wrap">
                      <span className="agent-ledger-cancelled-icon">🚫</span>
                      <span className="agent-ledger-cancelled-heading">Cancelled Receipts</span>
                    </div>
                    <span className={`agent-ledger-cancelled-count-pill ${groupedTransactions.cancelled.totalCount > 0 ? 'has-cancelled' : ''}`}>
                      {groupedTransactions.cancelled.totalCount} {groupedTransactions.cancelled.totalCount === 1 ? 'voided' : 'voided'}
                    </span>
                  </div>

                  {groupedTransactions.cancelled.items.length === 0 ? (
                    <div className="agent-ledger-cancelled-empty">
                      <span>No cancelled receipts recorded for this date.</span>
                    </div>
                  ) : (
                    <>
                      <div className="agent-ledger-tx-list">
                        {groupedTransactions.cancelled.items.map((tx) => {
                          const isDeposit = (tx.type || 'D') === 'D'
                          const isCash = (tx.mode || 'C') === 'C'

                          return (
                            <div
                              key={tx._id}
                              className="agent-ledger-tx-item is-cancelled"
                              onClick={() => onSelectTransaction && onSelectTransaction(tx)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  onSelectTransaction && onSelectTransaction(tx)
                                }
                              }}
                              title="Click to view voided transaction details"
                              role="button"
                              tabIndex={0}
                            >
                              <div className="agent-ledger-tx-left">
                                <div className="agent-ledger-tx-time-row">
                                  <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                                  <span className="agent-ledger-tx-ref">#{tx.receiptNo}</span>
                                </div>
                                <div className="agent-ledger-tx-cust-name">
                                  {tx.customer}
                                  {tx.shopName ? ` • ${tx.shopName}` : ''}
                                </div>
                                <div className="agent-ledger-tx-meta-row">
                                  <span className="agent-ledger-badge status-cancelled">
                                    CANCELLED
                                  </span>
                                  <span className={`agent-ledger-badge ${isDeposit ? 'type-deposit' : 'type-payout'}`}>
                                    {isDeposit ? 'DEP' : 'WDL'}
                                  </span>
                                  <span className={`agent-ledger-badge ${isCash ? 'mode-cash' : 'mode-transfer'}`}>
                                    {isCash ? 'Cash' : 'Transfer'}
                                  </span>
                                </div>
                                {tx.notes && (
                                  <div className="agent-ledger-cancel-reason">
                                    Void Reason: {tx.notes}
                                  </div>
                                )}
                              </div>

                              <div className="agent-ledger-tx-right">
                                <span className="agent-ledger-tx-amount is-cancelled-amount">
                                  {isDeposit ? '+' : '-'}
                                  {money(tx.amount)}
                                </span>
                                <span className="agent-ledger-tx-scheme-tag">
                                  {tx.scheme?.slice(0, 16)}
                                </span>
                              </div>
                            </div>
                          )
                        })}
                      </div>

                      {/* Cancelled Subtotals Bar */}
                      <div className="agent-ledger-group-subtotal-bar is-cancelled-bar">
                        <div className="agent-ledger-subtotal-col">
                          <span className="subtotal-label">Voided Receipts ({groupedTransactions.cancelled.receiptCount})</span>
                          <span className="subtotal-val text-rose">{money(groupedTransactions.cancelled.receipts)}</span>
                        </div>
                        {groupedTransactions.cancelled.paymentCount > 0 && (
                          <div className="agent-ledger-subtotal-col">
                            <span className="subtotal-label">Voided Payments ({groupedTransactions.cancelled.paymentCount})</span>
                            <span className="subtotal-val text-rose">{money(groupedTransactions.cancelled.payments)}</span>
                          </div>
                        )}
                        <div className="agent-ledger-subtotal-col is-net">
                          <span className="subtotal-label">Total Voided Value ({groupedTransactions.cancelled.totalCount} tx)</span>
                          <span className="subtotal-val text-rose">{money(groupedTransactions.cancelled.total)}</span>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Reports End Summary: Totals Breakdown (Receipts, Payments, Cash Balance at Hand) */}
          <section className="agent-ledger-summary-report-card">
            <div className="agent-ledger-summary-head">
              <span className="agent-ledger-summary-title">Daily Collection Summary</span>
              <span className="agent-ledger-summary-date-tag">
                {formatDateLabel(selectedDate)}
              </span>
            </div>

            {/* Receipts Group */}
            <div className="agent-ledger-summary-group">
              <span className="agent-ledger-group-heading">Receipts (Deposits)</span>
              <table className="agent-ledger-summary-table">
                <tbody>
                  <tr>
                    <td>Cash Receipts ({summary.receipts?.cashCount || 0} txns)</td>
                    <td className="val">{money(summary.receipts?.cash)}</td>
                  </tr>
                  <tr>
                    <td>Transfer Receipts ({summary.receipts?.transferCount || 0} txns)</td>
                    <td className="val">{money(summary.receipts?.transfer)}</td>
                  </tr>
                  <tr className="total-row">
                    <td>TOTAL RECEIPTS</td>
                    <td className="val">{money(summary.receipts?.total)}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="agent-ledger-summary-divider" />

            {/* Payments Group */}
            <div className="agent-ledger-summary-group">
              <span className="agent-ledger-group-heading">Payments (Withdrawals)</span>
              <table className="agent-ledger-summary-table">
                <tbody>
                  <tr>
                    <td>Cash Payments ({summary.payments?.cashCount || 0} txns)</td>
                    <td className="val">{money(summary.payments?.cash)}</td>
                  </tr>
                  <tr>
                    <td>Transfer Payments ({summary.payments?.transferCount || 0} txns)</td>
                    <td className="val">{money(summary.payments?.transfer)}</td>
                  </tr>
                  <tr className="total-row">
                    <td>TOTAL PAYMENTS</td>
                    <td className="val">{money(summary.payments?.total)}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="agent-ledger-summary-divider" />

            {/* Cash Balance at Hand Final Highlight */}
            <div className="agent-ledger-final-balance-box">
              <div className="agent-ledger-final-balance-label">
                <strong>Cash Balance at Hand</strong>
              </div>
              <span className="agent-ledger-final-balance-val">
                {money(summary.cashBalanceAtHand)}
              </span>
            </div>
          </section>

          {/* Thermal Slip Layout (Visible in Print & Screen Preview) */}
          <div className="thermal-ledger-wrapper">
            <div className="thermal-ledger-slip print-area" id="thermal-ledger-slip">
              <div className="thermal-tear-edge top-tear" />

              <div className="thermal-ledger-header">
                <div className="thermal-ledger-bank-name">{bankName.toUpperCase()}</div>
                <div className="thermal-ledger-system-tag">FIELD CBS OPERATIONS • BILLSR</div>
                <div className="thermal-ledger-report-title">*** DAILY TRANSACTION LEDGER ***</div>
              </div>

              <div className="thermal-ledger-meta">
                <div className="thermal-ledger-meta-row">
                  <span>DATE:</span>
                  <span>{formatDateLabel(selectedDate).toUpperCase()}</span>
                </div>
                <div className="thermal-ledger-meta-row">
                  <span>AGENT:</span>
                  <span>{agentId} ({agentName.slice(0, 14)})</span>
                </div>
                <div className="thermal-ledger-meta-row">
                  <span>PRINTED:</span>
                  <span>
                    {new Date().toLocaleDateString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                    })} {new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}
                  </span>
                </div>
              </div>

              <div className="thermal-divider-double" />

              {/* Thermal Transactions Table Grouped by Mode & Cancelled Receipts */}
              {transactions.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '8px 0', fontSize: '10px' }}>
                  -- NO TRANSACTIONS RECORDED --
                </div>
              ) : (
                <>
                  {/* Cash Section in Thermal */}
                  {groupedTransactions.cash.items.length > 0 && (
                    <div className="thermal-group-block">
                      <div className="thermal-group-header">
                        <span>--- CASH TRANSACTIONS [{groupedTransactions.cash.totalCount}] ---</span>
                      </div>
                      <div className="thermal-tx-table-header">
                        <span>TIME</span>
                        <span>REC#</span>
                        <span>TYP</span>
                        <span>MOD</span>
                        <span style={{ textAlign: 'right' }}>AMOUNT</span>
                      </div>
                      <div className="thermal-divider-dashed" />
                      {groupedTransactions.cash.items.map((tx) => {
                        const isDeposit = (tx.type || 'D') === 'D'
                        return (
                          <div key={tx._id} className="thermal-tx-item-block">
                            <div className="thermal-tx-row-primary">
                              <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                              <span>{String(tx.receiptNo || '').slice(-8)}</span>
                              <span>{isDeposit ? 'DEP' : 'WDL'}</span>
                              <span>CSH</span>
                              <span style={{ textAlign: 'right' }}>
                                {isDeposit ? '+' : '-'}
                                {Number(tx.amount || 0).toFixed(2)}
                              </span>
                            </div>
                            <div className="thermal-tx-row-sub">
                              {tx.customer?.slice(0, 20)} ({tx.scheme?.slice(0, 10)})
                            </div>
                          </div>
                        )
                      })}
                      <div className="thermal-divider-dashed" />
                      <div className="thermal-group-subtotal">
                        <div className="thermal-sum-row bold">
                          <span>CASH SUB-TOTAL:</span>
                          <span>{money(groupedTransactions.cash.net)}</span>
                        </div>
                        <div className="thermal-sum-row">
                          <span>  Receipts ({groupedTransactions.cash.receiptCount}):</span>
                          <span>+{money(groupedTransactions.cash.receipts)}</span>
                        </div>
                        {groupedTransactions.cash.paymentCount > 0 && (
                          <div className="thermal-sum-row">
                            <span>  Payments ({groupedTransactions.cash.paymentCount}):</span>
                            <span>-{money(groupedTransactions.cash.payments)}</span>
                          </div>
                        )}
                      </div>
                      <div className="thermal-divider-double" />
                    </div>
                  )}

                  {/* Transfer Section in Thermal */}
                  {groupedTransactions.transfer.items.length > 0 && (
                    <div className="thermal-group-block">
                      <div className="thermal-group-header">
                        <span>--- TRANSFER TRANSACTIONS [{groupedTransactions.transfer.totalCount}] ---</span>
                      </div>
                      <div className="thermal-tx-table-header">
                        <span>TIME</span>
                        <span>REC#</span>
                        <span>TYP</span>
                        <span>MOD</span>
                        <span style={{ textAlign: 'right' }}>AMOUNT</span>
                      </div>
                      <div className="thermal-divider-dashed" />
                      {groupedTransactions.transfer.items.map((tx) => {
                        const isDeposit = (tx.type || 'D') === 'D'
                        return (
                          <div key={tx._id} className="thermal-tx-item-block">
                            <div className="thermal-tx-row-primary">
                              <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                              <span>{String(tx.receiptNo || '').slice(-8)}</span>
                              <span>{isDeposit ? 'DEP' : 'WDL'}</span>
                              <span>XFR</span>
                              <span style={{ textAlign: 'right' }}>
                                {isDeposit ? '+' : '-'}
                                {Number(tx.amount || 0).toFixed(2)}
                              </span>
                            </div>
                            <div className="thermal-tx-row-sub">
                              {tx.customer?.slice(0, 20)} ({tx.scheme?.slice(0, 10)})
                            </div>
                          </div>
                        )
                      })}
                      <div className="thermal-divider-dashed" />
                      <div className="thermal-group-subtotal">
                        <div className="thermal-sum-row bold">
                          <span>TRANSFER SUB-TOTAL:</span>
                          <span>{money(groupedTransactions.transfer.net)}</span>
                        </div>
                        <div className="thermal-sum-row">
                          <span>  Receipts ({groupedTransactions.transfer.receiptCount}):</span>
                          <span>+{money(groupedTransactions.transfer.receipts)}</span>
                        </div>
                        {groupedTransactions.transfer.paymentCount > 0 && (
                          <div className="thermal-sum-row">
                            <span>  Payments ({groupedTransactions.transfer.paymentCount}):</span>
                            <span>-{money(groupedTransactions.transfer.payments)}</span>
                          </div>
                        )}
                      </div>
                      <div className="thermal-divider-double" />
                    </div>
                  )}

                  {/* Cancelled Section in Thermal */}
                  {groupedTransactions.cancelled.items.length > 0 && (
                    <div className="thermal-group-block is-cancelled">
                      <div className="thermal-group-header">
                        <span>--- CANCELLED RECEIPTS [{groupedTransactions.cancelled.totalCount}] ---</span>
                      </div>
                      <div className="thermal-tx-table-header">
                        <span>TIME</span>
                        <span>REC#</span>
                        <span>TYP</span>
                        <span>MOD</span>
                        <span style={{ textAlign: 'right' }}>AMOUNT</span>
                      </div>
                      <div className="thermal-divider-dashed" />
                      {groupedTransactions.cancelled.items.map((tx) => {
                        const isDeposit = (tx.type || 'D') === 'D'
                        const isCash = (tx.mode || 'C') === 'C'
                        return (
                          <div key={tx._id} className="thermal-tx-item-block">
                            <div className="thermal-tx-row-primary">
                              <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                              <span>{String(tx.receiptNo || '').slice(-8)}</span>
                              <span>{isDeposit ? 'DEP' : 'WDL'}</span>
                              <span>{isCash ? 'CSH' : 'XFR'}</span>
                              <span style={{ textAlign: 'right' }}>
                                {isDeposit ? '+' : '-'}
                                {Number(tx.amount || 0).toFixed(2)}
                              </span>
                            </div>
                            <div className="thermal-tx-row-sub">
                              {tx.customer?.slice(0, 20)} ({tx.scheme?.slice(0, 10)})
                            </div>
                            <div className="thermal-tx-cancelled-tag">
                              ** VOIDED: {tx.notes || 'CANCELLED'} **
                            </div>
                          </div>
                        )
                      })}
                      <div className="thermal-divider-dashed" />
                      <div className="thermal-group-subtotal">
                        <div className="thermal-sum-row bold">
                          <span>CANCELLED SUB-TOTAL:</span>
                          <span>{money(groupedTransactions.cancelled.total)}</span>
                        </div>
                        <div className="thermal-sum-row">
                          <span>  Voided Receipts ({groupedTransactions.cancelled.receiptCount}):</span>
                          <span>{money(groupedTransactions.cancelled.receipts)}</span>
                        </div>
                        {groupedTransactions.cancelled.paymentCount > 0 && (
                          <div className="thermal-sum-row">
                            <span>  Voided Payments ({groupedTransactions.cancelled.paymentCount}):</span>
                            <span>{money(groupedTransactions.cancelled.payments)}</span>
                          </div>
                        )}
                      </div>
                      <div className="thermal-divider-double" />
                    </div>
                  )}
                </>
              )}

              <div className="thermal-divider-double" />

              {/* Thermal Summary of Totals */}
              <div className="thermal-summary-block">
                <div className="thermal-summary-title">DAILY COLLECTION SUMMARY</div>
                <div className="thermal-divider-dashed" />

                <div className="thermal-sum-row bold">
                  <span>RECEIPTS:</span>
                  <span />
                </div>
                <div className="thermal-sum-row">
                  <span>  Cash Receipts:</span>
                  <span>{money(summary.receipts?.cash)}</span>
                </div>
                <div className="thermal-sum-row">
                  <span>  Transfer Receipts:</span>
                  <span>{money(summary.receipts?.transfer)}</span>
                </div>
                <div className="thermal-divider-dashed" />
                <div className="thermal-sum-row bold">
                  <span>  TOTAL RECEIPTS:</span>
                  <span>{money(summary.receipts?.total)}</span>
                </div>

                <div className="thermal-divider-dashed" />

                <div className="thermal-sum-row bold">
                  <span>PAYMENTS:</span>
                  <span />
                </div>
                <div className="thermal-sum-row">
                  <span>  Cash Payments:</span>
                  <span>{money(summary.payments?.cash)}</span>
                </div>
                <div className="thermal-sum-row">
                  <span>  Transfer Payments:</span>
                  <span>{money(summary.payments?.transfer)}</span>
                </div>
                <div className="thermal-divider-dashed" />
                <div className="thermal-sum-row bold">
                  <span>  TOTAL PAYMENTS:</span>
                  <span>{money(summary.payments?.total)}</span>
                </div>

                <div className="thermal-divider-double" />

                <div className="thermal-sum-row hero">
                  <span>CASH BALANCE AT HAND:</span>
                  <span>{money(summary.cashBalanceAtHand)}</span>
                </div>
                <div className="thermal-divider-double" />
              </div>

              <div className="thermal-ledger-footer">
                <span>Instant CBS committed audit records</span>
                <span>Generated via Billsr Field Terminal</span>
                <span>*** END OF DAILY REPORT ***</span>
              </div>

              <div className="thermal-tear-edge bottom-tear" />
            </div>
          </div>
        </main>

        {/* Bottom Navigation */}
        <nav className="agent-ledger-nav" aria-label="Agent Navigation">
          <button
            type="button"
            className="agent-ledger-nav-btn"
            onClick={onNavigateHome}
          >
            <img src={navHomeIcon} alt="" width="18" height="18" />
            <span>Home</span>
          </button>

          <button
            type="button"
            className="agent-ledger-nav-btn"
            onClick={onNavigateTransact}
          >
            <img src={navTransactIcon} alt="" width="20" height="15" />
            <span>Transact</span>
          </button>

          <button
            type="button"
            className="agent-ledger-nav-btn"
            onClick={onNavigateCustomers || onNavigateHome}
          >
            <img src={navCustomersIcon} alt="" width="18" height="18" />
            <span>Customers</span>
          </button>

          <button
            type="button"
            className="agent-ledger-nav-btn"
            onClick={onNavigateOnboard}
          >
            <img src={navOnboardIcon} alt="" width="20" height="15" />
            <span>Onboard</span>
          </button>

          <button
            type="button"
            className="agent-ledger-nav-btn is-active"
            aria-current="page"
          >
            <img src={navLedgerIcon} alt="" width="18" height="20" />
            <span>Ledger</span>
          </button>
        </nav>
      </div>
    </div>
  )
}
