import { useState, useEffect, useCallback, useRef } from 'react'
import { TRANSACTION_CHANGE_EVENTS, useSocketEvent } from '../hooks/useSocketEvent'
import { getHandoverSummary, confirmHandover, createAgentTransaction } from '../services/agentService'
import { readOfflineTransactions, syncOfflineTransactions } from '../utils/offlineCollections'
import AgentHeader from '../components/AgentHeader'
import AgentBottomNav from '../components/AgentBottomNav'
import ThermalHandoverReport from '../components/ThermalHandoverReport'
import { useToast } from '../context/ToastContext'
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY } from '../utils/dateFormat'
import './AgentHandoverPage.css'
import '../styles/thermal-print.css'
import { confirmForSlip, forDates } from '../utils/handoverSlip'
import { money } from '../utils/money'
import { istDayKey, istDayStart } from '../utils/dateFormat'

// ─── Helpers ─────────────────────────────────────────────────────────────────


/** Format "YYYY-MM-DD" → "DD/MM/YYYY" for display */
const displayDate = (iso) => formatDateDDMMYYYY(iso)

/** Format a Date or ISO string → "DD/MM/YYYY" for display */
const displayFromDate = (d) => {
  if (!d) return '—'
  return displayDate(istDayKey(d))
}

/** Currency formatter */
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
  const today = istDayKey()
  const yesterday = istDayKey(istDayStart(today).getTime() - 86400000)

  const defaultFrom = (() => {
    if (agent?.last_handover_date) {
      const result = istDayKey(new Date(agent.last_handover_date).getTime() + 86400000)
      return result <= today ? result : today
    }
    return yesterday
  })()

  const defaultTo = defaultFrom > yesterday ? today : yesterday

  const [fromDate, setFromDate] = useState(defaultFrom)
  const [toDate, setToDate] = useState(defaultTo)
  const [loadedSummary, setSummary] = useState(null)
  const [loading, setLoading] = useState(Boolean(defaultFrom && defaultTo && defaultFrom <= defaultTo))
  const [confirming, setConfirming] = useState(false)
  // What the server saved: offline uploads during confirm can change the totals after the report was made.
  const [confirmedSummary, setConfirmedSummary] = useState(null)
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
    setConfirmedSummary(null)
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
  const summary = forDates(loadedSummary, fromDate, toDate)
  const confirmed = forDates(confirmedSummary, fromDate, toDate)
  const overlaps = summary?.overlaps ?? []
  const isZeroHandover = Number(summary?.cashInHand || 0) <= 0

  const handleConfirmAndPrint = async () => {
    if (!summary || overlaps.length > 0 || isZeroHandover) return
    if (!confirmed) {
      setConfirming(true)
      try {
        // Upload offline collections first: the server closes the day at confirm time, so a later upload would be refused.
        const { remainingCount = 0 } = await syncOfflineTransactions(user, createAgentTransaction)
        // Failed uploads were never recorded; the agent must discard them from the header before handing over.
        const failedLeft = (
          await readOfflineTransactions(user).catch(() => {
            throw new Error('The saved collections on this device could not be read, so the handover cannot be confirmed.')
          })
        ).filter((i) => i.status === 'failed').length
        if (remainingCount > 0 || failedLeft > 0) {
          toast.error(
            remainingCount > 0
              ? `${remainingCount} offline collection${remainingCount > 1 ? 's are' : ' is'} not uploaded yet. Wait for the upload, then confirm.`
              : `${failedLeft} offline collection${failedLeft > 1 ? 's' : ''} failed to upload. Retry or discard ${failedLeft > 1 ? 'them' : 'it'} from the header, then confirm.`,
            'Handover',
            5000,
          )
          setConfirming(false)
          return
        }
        setConfirmedSummary(await confirmForSlip(fromDate, toDate, { getSummary: getHandoverSummary, confirm: confirmHandover }))
        // Reload summary so the saved handover appears in history.
        getHandoverSummary(fromDate, toDate)
          .then((data) => setSummary(data))
          .catch(() => { })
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
  const slip = confirmed ?? summary
  const currentReport = slip && {
    title: 'CASH HANDOVER REPORT',
    periodFrom: displayDate(fromDate),
    periodTo: displayDate(toDate),
    sigDate: displayDate(toDate),
    confirmedAt: null,
    collected: slip.collected,
    payouts: slip.payouts,
    cashInHand: slip.cashInHand,
    transactionCount: slip.transactionCount,
    dailyBreakdown: slip.dailyBreakdown,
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
  const report = slip ? (historyReport || currentReport) : null

  // ── Render ─────────────────────────────────────────────────────────────────
  // Totals and balances on this page depend on receipts, so reload when a receipt's status changes.
  useSocketEvent(
    TRANSACTION_CHANGE_EVENTS,
    () => {
      fetchSummary()
    },
    { debounceMs: 300 },
  )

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
      <ThermalHandoverReport
        printRef={printRef}
        report={report}
        summary={slip}
        displayDate={displayDate}
        money={money}
      />
      {/* ── End Print Area ────────────────────────────────────────────────── */}

      {/* ── Bottom screen controls ────────────────────────────────────────── */}
      <div className="ahp-screen-content">
        {/* Overlap warning (screen only) */}
        {overlaps.length > 0 && (
          <div className="ahp-overlap-warning" role="alert">
            <strong>This period overlaps an existing handover.</strong>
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
