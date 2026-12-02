import { useState, useEffect, useCallback, useRef } from 'react'
import { getHandoverSummary, confirmHandover, createAgentTransaction } from '../services/agentService'
import { syncOfflineTransactions } from '../utils/offlineCollections'
import AgentHeader from '../components/AgentHeader'
import AgentBottomNav from '../components/AgentBottomNav'
import { useToast } from '../context/ToastContext'
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY } from '../utils/dateFormat'
import './AgentHandoverPage.css'
import '../styles/thermal-print.css'

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Format a Date → "YYYY-MM-DD" (local) */
const toISODate = (d) => {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Format "YYYY-MM-DD" → "DD/MM/YYYY" for display */
const displayDate = (iso) => formatDateDDMMYYYY(iso)

/** Format a Date or ISO string → "DD/MM/YYYY" for display */
const displayFromDate = (d) => {
  if (!d) return '—'
  return displayDate(toISODate(new Date(d)))
}

/** Currency formatter */
const money = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

// ─── Component ────────────────────────────────────────────────────────────────

export default function AgentHandoverPage({
  user,
  agent,
  onNavigateHome,
  onNavigateTransact,
  onNavigateCustomers,
  onNavigateRoutes,
  onNavigateLedger,
  onLoggedOut,
  popup = false,
}) {
  const { toast } = useToast()
  const printRef = useRef(null)

  // ── Default dates ──────────────────────────────────────────────────────────
  // toDate = yesterday (max = today); fromDate = day after last handover (capped at today)
  const today = toISODate(new Date())
  const yesterday = (() => {
    const d = new Date()
    d.setDate(d.getDate() - 1)
    return toISODate(d)
  })()

  const defaultFrom = (() => {
    if (agent?.last_handover_date) {
      const after = new Date(agent.last_handover_date)
      after.setDate(after.getDate() + 1)
      const result = toISODate(after)
      return result <= today ? result : today
    }
    return yesterday
  })()

  const defaultTo = defaultFrom > yesterday ? today : yesterday

  const [fromDate, setFromDate] = useState(defaultFrom)
  const [toDate, setToDate] = useState(defaultTo)
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(Boolean(defaultFrom && defaultTo && defaultFrom <= defaultTo))
  const [confirming, setConfirming] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  // Confirmed history record expanded inline below its date row
  const [viewingHistory, setViewingHistory] = useState(null)
  // History record temporarily loaded into .ahp-print-area for thermal printing
  const [printingHistory, setPrintingHistory] = useState(null)
  // Each print click bumps this counter; the effect prints once the report has rendered.
  const [printRequest, setPrintRequest] = useState(0)

  useEffect(() => {
    if (printRequest > 0) window.print()
  }, [printRequest])

  useEffect(() => {
    const handleAfterPrint = () => setPrintingHistory(null)
    window.addEventListener('afterprint', handleAfterPrint)
    return () => window.removeEventListener('afterprint', handleAfterPrint)
  }, [])

  // ── Fetch summary ──────────────────────────────────────────────────────────
  const fetchSummary = useCallback(async () => {
    if (!fromDate || !toDate) return
    if (fromDate > toDate) {
      toast.error('From Date cannot be after To Date.', 'Date Error', 2500)
      return
    }
    setLoading(true)
    setSummary(null)
    setViewingHistory(null)
    setConfirmed(false)
    try {
      const data = await getHandoverSummary(fromDate, toDate)
      setSummary(data)
    } catch (err) {
      toast.error(err?.message ?? 'Failed to load handover summary.', 'Handover', 3000)
    } finally {
      setLoading(false)
    }
  }, [fromDate, toDate, toast])

  // Auto-load on mount when both default dates are valid
  useEffect(() => {
    if (!defaultFrom || !defaultTo || defaultFrom > defaultTo) return undefined
    let cancelled = false
    getHandoverSummary(defaultFrom, defaultTo)
      .then((data) => {
        if (!cancelled) setSummary(data)
      })
      .catch((err) => {
        if (!cancelled) toast.error(err?.message ?? 'Failed to load handover summary.', 'Handover', 3000)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Confirm & Print ────────────────────────────────────────────────────────
  const overlaps = summary?.overlaps ?? []
  const isZeroHandover = Number(summary?.cashInHand || 0) <= 0

  const handleConfirmAndPrint = async () => {
    if (!summary || overlaps.length > 0 || isZeroHandover) return
    if (!confirmed) {
      setConfirming(true)
      try {
        // Upload offline collections first: the server closes the day at confirm time, so a later upload would be refused.
        const { remainingCount = 0 } = await syncOfflineTransactions(user, createAgentTransaction)
        if (remainingCount > 0) {
          toast.error(
            `${remainingCount} offline collection${remainingCount > 1 ? 's are' : ' is'} not uploaded yet. Wait for the upload, then confirm.`,
            'Handover',
            5000,
          )
          setConfirming(false)
          return
        }
        await confirmHandover(fromDate, toDate)
        setConfirmed(true)
        // Reload summary so the saved handover appears in history.
        getHandoverSummary(fromDate, toDate)
          .then((data) => setSummary(data))
          .catch(() => {})
      } catch (err) {
        toast.error(err?.message ?? 'Confirmation failed.', 'Handover', 3000)
        setConfirming(false)
        return
      }
      setConfirming(false)
    }
    setViewingHistory(null)
    setPrintingHistory(null)
    setPrintRequest((n) => n + 1)
  }

  // ── Report shown in the print area (current handover or a history duplicate) ──
  const currentReport = summary && {
    title: 'CASH HANDOVER REPORT',
    periodFrom: displayDate(fromDate),
    periodTo: displayDate(toDate),
    sigDate: displayDate(toDate),
    confirmedAt: null,
    collected: summary.collected,
    payouts: summary.payouts,
    cashInHand: summary.cashInHand,
    transactionCount: summary.transactionCount,
    dailyBreakdown: summary.dailyBreakdown,
  }
  const historyReport = printingHistory && {
    title: 'DUPLICATE HANDOVER REPORT',
    periodFrom: displayFromDate(printingHistory.from_date),
    periodTo: displayFromDate(printingHistory.to_date),
    sigDate: displayFromDate(printingHistory.to_date),
    confirmedAt: printingHistory.confirmed_at,
    collected: printingHistory.collected,
    payouts: printingHistory.payouts,
    cashInHand: printingHistory.cash_in_hand,
    transactionCount: printingHistory.transaction_count,
    dailyBreakdown: [],
  }
  const report = summary ? (historyReport || currentReport) : null

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className={`ahp-root${popup ? ' ahp-root-popup' : ''}`}>
      {/* Header (hidden on print; the popup has its own title bar) */}
      {!popup && (
        <AgentHeader
          subtitle="Cash Handover"
          user={user}
          agent={agent}
          onNavigateHome={onNavigateHome}
          onLoggedOut={onLoggedOut}
        />
      )}

      {/* ── Top controls: Date selector + Generate Report ─────────────────── */}
      <div className="ahp-controls-top">
        <div className="ahp-date-card">
          <div className="ahp-date-field">
            <label className="ahp-date-label" htmlFor="ahp-from">From Date</label>
            <input
              id="ahp-from"
              type="date"
              className="ahp-date-input"
              value={fromDate}
              max={toDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
            {agent?.last_handover_date && (
              <span className="ahp-date-hint">
                Last handover: {displayFromDate(agent.last_handover_date)}
              </span>
            )}
          </div>
          <div className="ahp-date-field">
            <label className="ahp-date-label" htmlFor="ahp-to">To Date</label>
            <input
              id="ahp-to"
              type="date"
              className="ahp-date-input"
              value={toDate}
              min={fromDate}
              max={today}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
        </div>

        <div className="ahp-top-actions">
          <button
            className="ahp-btn ahp-btn-generate"
            onClick={fetchSummary}
            disabled={loading || !fromDate || !toDate}
          >
            {loading ? (
              <span className="ahp-spinner" aria-label="Loading…" />
            ) : (
              'Generate Report'
            )}
          </button>

          {summary && (
            <button
              className="ahp-btn ahp-btn-confirm-print"
              onClick={handleConfirmAndPrint}
              disabled={confirming || loading || overlaps.length > 0 || isZeroHandover}
            >
              {confirming ? 'Confirming…' : 'Confirm and Print Report'}
            </button>
          )}
        </div>
      </div>

      {/* ── Print Area (current report, or the selected history duplicate) ── */}
      {report && (
        <div ref={printRef} className="ahp-print-area">
          {/* Thermal header — only visible in print */}
          <div className="ahp-thermal-header">
            <div className="ahp-thermal-bank">{summary.bankName ?? ''}</div>
            <div className="ahp-thermal-title">{report.title}</div>
            <div className="ahp-thermal-meta">
              <span>Agent: {summary.agentName ?? '—'}</span>
              <span>Code: {summary.agentCode ?? '—'}</span>
            </div>
            <div className="ahp-thermal-period">
              Period: {report.periodFrom} – {report.periodTo}
            </div>
            <div className="ahp-thermal-divider">────────────────────────</div>
          </div>

          {/* Summary table (shown on screen too) */}
          <div className="ahp-summary">
            {/* Collections */}
            <div className="ahp-section-label">Total Collected</div>
            <div className="ahp-row">
              <span className="ahp-row-label">Cash</span>
              <span className="ahp-row-value ahp-green">{money(report.collected.cash)}</span>
            </div>
            <div className="ahp-row">
              <span className="ahp-row-label">Transfer</span>
              <span className="ahp-row-value ahp-green">{money(report.collected.transfer)}</span>
            </div>
            <div className="ahp-row ahp-row-total">
              <span className="ahp-row-label">Total</span>
              <span className="ahp-row-value">{money(report.collected.total)}</span>
            </div>

            <div className="ahp-divider" />

            {/* Payouts */}
            <div className="ahp-section-label">Total Payout</div>
            <div className="ahp-row">
              <span className="ahp-row-label">Cash</span>
              <span className="ahp-row-value ahp-red">{money(report.payouts.cash)}</span>
            </div>
            <div className="ahp-row">
              <span className="ahp-row-label">Transfer</span>
              <span className="ahp-row-value ahp-red">{money(report.payouts.transfer)}</span>
            </div>
            <div className="ahp-row ahp-row-total">
              <span className="ahp-row-label">Total</span>
              <span className="ahp-row-value">{money(report.payouts.total)}</span>
            </div>

            <div className="ahp-divider" />

            {/* Daily Cash in Hand */}
            {Array.isArray(report.dailyBreakdown) && report.dailyBreakdown.length > 0 && (
              <>
                <div className="ahp-section-label">Daily Cash in Hand</div>
                {report.dailyBreakdown.map((day) => (
                  <div className="ahp-row" key={day.date}>
                    <span className="ahp-row-label">{displayDate(day.date)}</span>
                    <span className="ahp-row-value">{money(day.cashInHand)}</span>
                  </div>
                ))}
                <div className="ahp-divider" />
              </>
            )}

            {/* Cash in Hand */}
            <div className="ahp-cash-in-hand">
              <span className="ahp-cih-label">Total Cash to Hand Over</span>
              <span className="ahp-cih-value">{money(report.cashInHand)}</span>
            </div>

            <div className="ahp-divider" />

            {/* Tx count */}
            <div className="ahp-row ahp-row-meta">
              <span className="ahp-row-label">Transactions</span>
              <span className="ahp-row-value">{report.transactionCount}</span>
            </div>
          </div>

          {/* Signature block */}
          <div className="ahp-signature-block">
            <div className="ahp-sig-row">
              <div className="ahp-sig-col">
                <div className="ahp-sig-line" />
                <div className="ahp-sig-label">Agent Signature</div>
                <div className="ahp-sig-name">{summary.agentName}</div>
              </div>
              <div className="ahp-sig-col">
                <div className="ahp-sig-line" />
                <div className="ahp-sig-label">Received By</div>
                <div className="ahp-sig-name">&nbsp;</div>
              </div>
            </div>
            <div className="ahp-sig-date">Date: {report.sigDate}</div>
          </div>

          {/* Thermal footer */}
          <div className="ahp-thermal-footer">
            <div className="ahp-thermal-divider">────────────────────────</div>
            {report.confirmedAt && (
              <div className="ahp-thermal-ts">
                Confirmed: {formatDateTimeDDMMYYYY(report.confirmedAt)}
              </div>
            )}
            <div className="ahp-thermal-ts">
              Printed: {formatDateTimeDDMMYYYY(new Date())}
            </div>
          </div>
        </div>
      )}
      {/* ── End Print Area ────────────────────────────────────────────────── */}

      {/* ── Bottom screen controls ────────────────────────────────────────── */}
      <div className="ahp-screen-content">
        {/* Overlap warning (screen only) */}
        {overlaps.length > 0 && (
          <div className="ahp-overlap-warning" role="alert">
            <strong>This period overlaps an existing handover, so it cannot be confirmed.</strong>
            {overlaps.map((o) => (
              <div key={o._id ?? `${o.from_date}-${o.to_date}`}>
                {displayFromDate(o.from_date)} – {displayFromDate(o.to_date)}
              </div>
            ))}
          </div>
        )}

        {/* Error / empty state */}
        {!loading && !summary && (
          <div className="ahp-empty">
            <p>Select a date range and generate the report.</p>
          </div>
        )}

        {/* Confirmed handover history (screen only; hidden on print) */}
        {summary && (summary.history ?? []).length > 0 && (
          <div className="ahp-history">
            <div className="ahp-section-label">Handover History</div>
            {summary.history.map((h) => {
              const isOpen = viewingHistory?._id === h._id
              return (
                <div className={`ahp-history-card ${isOpen ? 'is-open' : ''}`} key={h._id ?? `${h.from_date}-${h.to_date}`}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    className={`ahp-history-item ${isOpen ? 'is-active' : ''}`}
                    onClick={() => setViewingHistory((prev) => (prev?._id === h._id ? null : h))}
                  >
                    <span className="ahp-history-field">
                      <span className="ahp-history-label">Date</span>
                      <span className="ahp-history-value">
                        {displayFromDate(h.from_date)} – {displayFromDate(h.to_date)}
                      </span>
                    </span>
                    <span className="ahp-history-field ahp-history-field-end">
                      <span className="ahp-history-label">Amount</span>
                      <span className="ahp-history-value">{money(h.cash_in_hand)}</span>
                    </span>
                  </button>

                  {isOpen && (
                    <div className="ahp-history-detail">
                      <div className="ahp-row">
                        <span className="ahp-row-label">Collected (Cash)</span>
                        <span className="ahp-row-value ahp-green">{money(h.collected?.cash)}</span>
                      </div>
                      <div className="ahp-row">
                        <span className="ahp-row-label">Collected (Transfer)</span>
                        <span className="ahp-row-value ahp-green">{money(h.collected?.transfer)}</span>
                      </div>
                      <div className="ahp-row">
                        <span className="ahp-row-label">Payouts (Cash)</span>
                        <span className="ahp-row-value ahp-red">{money(h.payouts?.cash)}</span>
                      </div>
                      <div className="ahp-row">
                        <span className="ahp-row-label">Payouts (Transfer)</span>
                        <span className="ahp-row-value ahp-red">{money(h.payouts?.transfer)}</span>
                      </div>
                      <div className="ahp-row ahp-row-total">
                        <span className="ahp-row-label">Cash Handed Over</span>
                        <span className="ahp-row-value">{money(h.cash_in_hand)}</span>
                      </div>
                      <div className="ahp-row ahp-row-meta">
                        <span className="ahp-row-label">Transactions</span>
                        <span className="ahp-row-value">{h.transaction_count ?? 0}</span>
                      </div>
                      {h.confirmed_at && (
                        <div className="ahp-row ahp-row-meta">
                          <span className="ahp-row-label">Confirmed</span>
                          <span className="ahp-row-value">{formatDateTimeDDMMYYYY(h.confirmed_at)}</span>
                        </div>
                      )}
                      <div className="ahp-history-actions">
                        <button
                          type="button"
                          className="ahp-btn"
                          onClick={() => setViewingHistory(null)}
                        >
                          Close
                        </button>
                        <button
                          type="button"
                          className="ahp-btn ahp-btn-confirm-print"
                          onClick={() => {
                            setPrintingHistory(h)
                            setPrintRequest((n) => n + 1)
                          }}
                        >
                          Print Duplicate Report
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {!popup && (
        <AgentBottomNav
          activeTab="home"
          onNavigateHome={onNavigateHome}
          onNavigateTransact={onNavigateTransact}
          onNavigateCustomers={onNavigateCustomers}
          onNavigateRoutes={onNavigateRoutes}
          onNavigateLedger={onNavigateLedger}
        />
      )}
    </div>
  )
}
