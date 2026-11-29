import { useState, useEffect, useCallback, useRef } from 'react'
import { getHandoverSummary, confirmHandover } from '../services/agentService'
import AgentHeader from '../components/AgentHeader'
import AgentBottomNav from '../components/AgentBottomNav'
import { useToast } from '../context/ToastContext'
import './AgentHandoverPage.css'

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Format a Date → "YYYY-MM-DD" (local) */
const toISODate = (d) => {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Format "YYYY-MM-DD" → "DD MMM YYYY" for display */
const displayDate = (iso) => {
  if (!iso) return '—'
  const [y, m, d] = iso.split('-').map(Number)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${String(d).padStart(2, '0')} ${months[m - 1]} ${y}`
}

/** Format "YYYY-MM-DD" → "DD MMM YYYY" from a Date object */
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
  onNavigateOnboard,
  onNavigateLedger,
  onLoggedOut,
}) {
  const { toast } = useToast()
  const printRef = useRef(null)

  // ── Default dates ──────────────────────────────────────────────────────────
  // toDate = yesterday; fromDate = day after last handover (or toDate if unknown)
  const yesterday = (() => {
    const d = new Date()
    d.setDate(d.getDate() - 1)
    return toISODate(d)
  })()

  const defaultFrom = (() => {
    if (agent?.last_handover_date) {
      const after = new Date(agent.last_handover_date)
      after.setDate(after.getDate() + 1)
      // Don't exceed yesterday
      const result = toISODate(after)
      return result <= yesterday ? result : yesterday
    }
    return yesterday
  })()

  const [fromDate, setFromDate] = useState(defaultFrom)
  const [toDate, setToDate] = useState(yesterday)
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(Boolean(defaultFrom && yesterday && defaultFrom <= yesterday))
  const [confirming, setConfirming] = useState(false)
  const [confirmed, setConfirmed] = useState(false)

  // ── Fetch summary ──────────────────────────────────────────────────────────
  const fetchSummary = useCallback(async () => {
    if (!fromDate || !toDate) return
    if (fromDate > toDate) {
      toast.error('From Date cannot be after To Date.', 'Date Error', 2500)
      return
    }
    setLoading(true)
    setSummary(null)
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
    if (!defaultFrom || !yesterday || defaultFrom > yesterday) return undefined
    let cancelled = false
    getHandoverSummary(defaultFrom, yesterday)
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

  // ── Confirm handover ───────────────────────────────────────────────────────
  const handleConfirm = async () => {
    if (!summary) return
    setConfirming(true)
    try {
      await confirmHandover(toDate)
      setConfirmed(true)
      toast.success('Handover confirmed successfully.', 'Cash Handover', 3000)
    } catch (err) {
      toast.error(err?.message ?? 'Confirmation failed.', 'Handover', 3000)
    } finally {
      setConfirming(false)
    }
  }

  // ── Print ──────────────────────────────────────────────────────────────────
  const handlePrint = () => {
    if (!summary) return
    window.print()
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="ahp-root">
      {/* Header (hidden on print) */}
      <AgentHeader
        subtitle="Cash Handover"
        user={user}
        agent={agent}
        onNavigateHome={onNavigateHome}
        onLoggedOut={onLoggedOut}
      />

      {/* ── Print Area ───────────────────────────────────────────────────── */}
      <div ref={printRef} className="ahp-print-area">
        {/* Thermal header — only visible in print */}
        <div className="ahp-thermal-header">
          <div className="ahp-thermal-bank">{summary?.bankName ?? ''}</div>
          <div className="ahp-thermal-title">CASH HANDOVER REPORT</div>
          <div className="ahp-thermal-meta">
            <span>Agent: {summary?.agentName ?? '—'}</span>
            <span>Code: {summary?.agentCode ?? '—'}</span>
          </div>
          <div className="ahp-thermal-period">
            Period: {displayDate(fromDate)} – {displayDate(toDate)}
          </div>
          <div className="ahp-thermal-divider">────────────────────────</div>
        </div>

        {/* Summary table (shown on screen too) */}
        {summary && (
          <div className="ahp-summary">
            {/* Collections */}
            <div className="ahp-section-label">Total Collected</div>
            <div className="ahp-row">
              <span className="ahp-row-label">Cash</span>
              <span className="ahp-row-value ahp-green">{money(summary.collected.cash)}</span>
            </div>
            <div className="ahp-row">
              <span className="ahp-row-label">Transfer</span>
              <span className="ahp-row-value ahp-green">{money(summary.collected.transfer)}</span>
            </div>
            <div className="ahp-row ahp-row-total">
              <span className="ahp-row-label">Total</span>
              <span className="ahp-row-value">{money(summary.collected.total)}</span>
            </div>

            <div className="ahp-divider" />

            {/* Payouts */}
            <div className="ahp-section-label">Total Payout</div>
            <div className="ahp-row">
              <span className="ahp-row-label">Cash</span>
              <span className="ahp-row-value ahp-red">{money(summary.payouts.cash)}</span>
            </div>
            <div className="ahp-row">
              <span className="ahp-row-label">Transfer</span>
              <span className="ahp-row-value ahp-red">{money(summary.payouts.transfer)}</span>
            </div>
            <div className="ahp-row ahp-row-total">
              <span className="ahp-row-label">Total</span>
              <span className="ahp-row-value">{money(summary.payouts.total)}</span>
            </div>

            <div className="ahp-divider" />

            {/* Cash in Hand */}
            <div className="ahp-cash-in-hand">
              <span className="ahp-cih-label">Total Cash to Hand Over</span>
              <span className="ahp-cih-value">{money(summary.cashInHand)}</span>
            </div>

            <div className="ahp-divider" />

            {/* Tx count */}
            <div className="ahp-row ahp-row-meta">
              <span className="ahp-row-label">Transactions</span>
              <span className="ahp-row-value">{summary.transactionCount}</span>
            </div>
          </div>
        )}

        {/* Signature block */}
        {summary && (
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
            <div className="ahp-sig-date">Date: {displayDate(toDate)}</div>
          </div>
        )}

        {/* Thermal footer */}
        {summary && (
          <div className="ahp-thermal-footer">
            <div className="ahp-thermal-divider">────────────────────────</div>
            <div className="ahp-thermal-ts">
              Printed: {new Date().toLocaleString('en-IN', { hour12: true })}
            </div>
          </div>
        )}
      </div>
      {/* ── End Print Area ────────────────────────────────────────────────── */}

      {/* ── Screen-only controls ──────────────────────────────────────────── */}
      <div className="ahp-screen-content">
        {/* Date pickers */}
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
              max={yesterday}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
        </div>

        {/* Generate button */}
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

        {/* Error / empty state */}
        {!loading && !summary && (
          <div className="ahp-empty">
            <p>Select a date range and generate the report.</p>
          </div>
        )}

        {/* Action buttons — shown after report is loaded */}
        {summary && (
          <div className="ahp-action-row">
            <button className="ahp-btn ahp-btn-print" onClick={handlePrint}>
              🖨 Print Report
            </button>
            {!confirmed ? (
              <button
                className="ahp-btn ahp-btn-confirm"
                onClick={handleConfirm}
                disabled={confirming}
              >
                {confirming ? 'Confirming…' : '✓ Confirm Handover'}
              </button>
            ) : (
              <div className="ahp-confirmed-badge">✓ Handover Confirmed</div>
            )}
          </div>
        )}
      </div>

      <AgentBottomNav
        activeTab="home"
        onNavigateHome={onNavigateHome}
        onNavigateTransact={onNavigateTransact}
        onNavigateCustomers={onNavigateCustomers}
        onNavigateOnboard={onNavigateOnboard}
        onNavigateLedger={onNavigateLedger}
      />
    </div>
  )
}
