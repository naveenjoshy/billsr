import { useState, useEffect, useMemo } from 'react'
import { getAgentLedger } from '../services/agentService'
import { useToast } from '../context/ToastContext'
import './AgentLedgerPage.css'

// Icons
import succPrinterIcon from '../assets/agent/succ-printer.svg'
import navHomeIcon from '../assets/agent/nav-home.svg'
import navTransactIcon from '../assets/agent/nav-transact.svg'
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

export default function AgentLedgerPage({
  user,
  agent,
  onNavigateHome,
  onNavigateTransact,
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

  const transactions = ledgerData?.transactions || []
  const summary = ledgerData?.summary || {
    receipts: { cash: 0, transfer: 0, total: 0, count: 0, cashCount: 0, transferCount: 0 },
    payments: { cash: 0, transfer: 0, total: 0, count: 0, cashCount: 0, transferCount: 0 },
    cashBalanceAtHand: 0,
    currentHeldCash: 0,
    totalTransactions: 0,
  }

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
                <span>Xfer: {money(summary.receipts?.transfer)}</span>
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
                <span>Xfer: {money(summary.payments?.transfer)}</span>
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

          {/* Transactions Stream for the Selected Day */}
          <section className="agent-ledger-section-card">
            <div className="agent-ledger-section-head">
              <span className="agent-ledger-section-title">
                Day Transactions • {formatDateLabel(selectedDate)}
              </span>
              <span className="agent-ledger-section-count">
                {transactions.length} Records
              </span>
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
              <div className="agent-ledger-tx-list">
                {transactions.map((tx) => {
                  const isDeposit = (tx.type || 'D') === 'D'
                  const isCash = (tx.mode || 'C') === 'C'
                  const isCancelled = tx.statusCode === 'C' || tx.status === 'Cancelled'
                  const isPending = tx.statusCode === 'P' || tx.status === 'Pending Cancellation'

                  return (
                    <div
                      key={tx._id}
                      className={`agent-ledger-tx-item ${
                        isCancelled ? 'is-cancelled' : isPending ? 'is-pending-cancel' : ''
                      }`}
                      onClick={() => onSelectTransaction && onSelectTransaction(tx)}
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
                          <span
                            className={`agent-ledger-badge ${
                              isDeposit ? 'type-deposit' : 'type-payout'
                            }`}
                          >
                            {isDeposit ? 'DEP' : 'WDL'}
                          </span>
                          <span
                            className={`agent-ledger-badge ${
                              isCash ? 'mode-cash' : 'mode-transfer'
                            }`}
                          >
                            {isCash ? 'Cash' : 'Xfer'}
                          </span>
                          {isCancelled && (
                            <span className="agent-ledger-badge status-cancelled">
                              CANCELLED
                            </span>
                          )}
                          {isPending && (
                            <span className="agent-ledger-badge status-pending">
                              PENDING CANCEL
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="agent-ledger-tx-right">
                        <span
                          className={`agent-ledger-tx-amount ${
                            isDeposit ? 'is-deposit' : 'is-payout'
                          }`}
                        >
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
                <small>Net Day Cash Collected (Cash Receipts - Cash Payments)</small>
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

              {/* Thermal Transactions Table */}
              <div className="thermal-tx-table-header">
                <span>TIME</span>
                <span>REC#</span>
                <span>TYPE</span>
                <span>MOD</span>
                <span style={{ textAlign: 'right' }}>AMOUNT</span>
              </div>
              <div className="thermal-divider-dashed" />

              {transactions.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '8px 0', fontSize: '10px' }}>
                  -- NO TRANSACTIONS RECORDED --
                </div>
              ) : (
                transactions.map((tx) => {
                  const isDeposit = (tx.type || 'D') === 'D'
                  const isCash = (tx.mode || 'C') === 'C'
                  const isCancelled = tx.statusCode === 'C' || tx.status === 'Cancelled'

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
                      {isCancelled && (
                        <div className="thermal-tx-cancelled-tag">
                          ** CANCELLED / VOIDED **
                        </div>
                      )}
                    </div>
                  )
                })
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
