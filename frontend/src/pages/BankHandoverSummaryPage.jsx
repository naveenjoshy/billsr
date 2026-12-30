import { useCallback, useEffect, useMemo, useState } from 'react'
import './BankHomePage.css'
import './BankHandoverSummaryPage.css'
import BankShell from '../components/BankShell'
import { dateText, money } from '../components/bankShellUtils'
import { formatDateTimeDDMMYYYY } from '../utils/dateFormat'
import { useToast } from '../context/ToastContext'
import { TRANSACTION_CHANGE_EVENTS, useSocketEvent } from '../hooks/useSocketEvent'
import { getBankDashboard, verifyBankHandover } from '../services/bankService'
import { Loader } from '../components/Loader'

function formatDateTime(value) {
  return formatDateTimeDDMMYYYY(value)
}

export default function BankHandoverSummaryPage({ user, onNavigate, onUserUpdated, onLoggedOut }) {
  const { toast } = useToast()
  const [dashboard, setDashboard] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [verifyingHandover, setVerifyingHandover] = useState(null)
  const [verifyComment, setVerifyComment] = useState('')
  const [verifySubmitting, setVerifySubmitting] = useState(false)
  const [verifyError, setVerifyError] = useState('')

  const loadHandovers = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await getBankDashboard()
      setDashboard(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load handover summary')
    } finally {
      setLoading(false)
    }
  }, [])

  useSocketEvent(
    ['handover:submitted', ...TRANSACTION_CHANGE_EVENTS, 'reconnect'],
    () => {
      loadHandovers()
    },
    { debounceMs: 300 },
  )

  useEffect(() => {
    let isMounted = true
    getBankDashboard()
      .then((data) => {
        if (isMounted) setDashboard(data)
      })
      .catch((err) => {
        if (isMounted) {
          setError(err instanceof Error ? err.message : 'Unable to load handover summary')
        }
      })
      .finally(() => {
        if (isMounted) setLoading(false)
      })
    return () => {
      isMounted = false
    }
  }, [])

  const handovers = useMemo(() => dashboard?.handovers ?? [], [dashboard?.handovers])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return handovers
    return handovers.filter(
      (h) =>
        (h.agentName || '').toLowerCase().includes(q) ||
        (h.agentCode || '').toLowerCase().includes(q),
    )
  }, [handovers, search])

  const totalHandedOver = useMemo(
    () => filtered.reduce((sum, h) => sum + Number(h.cashInHand || 0), 0),
    [filtered],
  )

  const totalCollectedCash = useMemo(
    () => filtered.reduce((sum, h) => sum + Number(h.collectedCash || 0), 0),
    [filtered],
  )

  const handleOpenVerify = (handover) => {
    setVerifyingHandover(handover)
    setVerifyComment(handover.bankComment || '')
    setVerifyError('')
  }

  const handleConfirmVerify = async (e) => {
    if (e?.preventDefault) e.preventDefault()
    if (!verifyingHandover) return
    const target = verifyingHandover
    const commentText = verifyComment
    const prevDashboard = dashboard
    setVerifySubmitting(true)
    setVerifyError('')
    setVerifyingHandover(null)
    setVerifyComment('')

    setDashboard((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        handovers: (prev.handovers || []).map((h) =>
          h._id === target._id
            ? {
              ...h,
              bankVerified: true,
              bankVerifiedAt: new Date().toISOString(),
              bankComment: commentText.trim(),
            }
            : h,
        ),
      }
    })

    try {
      const res = await verifyBankHandover(target._id, commentText)
      setDashboard((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          handovers: (prev.handovers || []).map((h) =>
            h._id === target._id
              ? {
                ...h,
                bankVerified: true,
                bankVerifiedAt: res?.handover?.bankVerifiedAt || h.bankVerifiedAt,
                bankComment: res?.handover?.bankComment ?? commentText.trim(),
              }
              : h,
          ),
        }
      })
      toast.success('Handover verified and approved.', 'Verified')
    } catch (err) {
      setDashboard(prevDashboard)
      setVerifyingHandover(target)
      setVerifyComment(commentText)
      const msg = err?.message || 'Unable to verify handover.'
      setVerifyError(msg)
      toast.error(msg, 'Verification Failed')
    } finally {
      setVerifySubmitting(false)
    }
  }

  const displayName =
    dashboard?.user?.name && dashboard.user.name !== 'Unknown'
      ? dashboard.user.name
      : user?.name

  return (
    <BankShell
      active="handovers"
      bank={dashboard?.bank}
      designation={dashboard?.user?.designation}
      displayName={displayName}
      onLoggedOut={onLoggedOut}
      onNavigate={onNavigate}
      onUserUpdated={onUserUpdated}
      pendingCancellationsCount={dashboard?.kpis?.pendingCount ?? 0}
      user={user}
    >
      <main className="bank-main">
        {error && (
          <p className="bank-error" role="alert">
            {error} <button type="button" onClick={loadHandovers}>Retry</button>
          </p>
        )}

        <section className="bank-date-bar" aria-label="Handover summary header">
          <div className="bank-date-bar-left">
            <div className="bank-date-status-tag">
              <span className="bank-date-display-text">
                <strong>Agent Cash Handovers</strong> — Confirmed settlement records
              </span>
            </div>
          </div>
          <div className="bank-date-bar-right">
            <button
              type="button"
              className="bank-btn-refresh bank-date-refresh-btn"
              onClick={loadHandovers}
              disabled={loading}
              title="Reload confirmed cash handovers"
            >
              <svg
                className={`bank-refresh-icon ${loading ? 'is-spinning' : ''}`}
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="23 4 23 10 17 10" />
                <polyline points="1 20 1 14 7 14" />
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
              </svg>
              <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
            </button>
          </div>
        </section>

        <section className="bank-kpis is-four" aria-label="Handover metrics">
          <article className="bank-kpi">
            <p className="bank-kpi-label">CONFIRMED HANDOVERS</p>
            <p className="bank-kpi-value">{filtered.length}</p>
            <span className="bank-kpi-foot">All unverified, plus latest 50 verified</span>
          </article>
          <article className="bank-kpi">
            <p className="bank-kpi-label">TOTAL CASH HANDED OVER</p>
            <p className="bank-kpi-value">{money(totalHandedOver)}</p>
            <span className="bank-kpi-foot">Net cash in the handovers listed</span>
          </article>
          <article className="bank-kpi">
            <p className="bank-kpi-label">GROSS CASH COLLECTED</p>
            <p className="bank-kpi-value">{money(totalCollectedCash)}</p>
            <span className="bank-kpi-foot">Listed handovers, before payouts</span>
          </article>
          <article className="bank-kpi">
            <p className="bank-kpi-label">CURRENT CASH IN FIELD</p>
            <p className="bank-kpi-value">{money(dashboard?.kpis?.cashInField ?? 0)}</p>
            <span className="bank-kpi-foot">Pending agent handover</span>
          </article>
        </section>

        <section className="bank-card" aria-labelledby="handovers-page-title">
          <div className="bank-card-head">
            <div className="bank-card-title-wrap">
              <h2 id="handovers-page-title">
                Agent Cash Handover Summary
                <span className="bank-date-indicator">• Confirmed Settlement History</span>
              </h2>
            </div>
            <input
              aria-label="Search agent handovers"
              className="bank-search"
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by agent name or code..."
              value={search}
            />
          </div>

          <div className="bank-table-scroll">
            <table className="bank-table">
              <thead>
                <tr>
                  <th>AGENT</th>
                  <th>PERIOD</th>
                  <th className="is-right">COLLECTED (CASH)</th>
                  <th className="is-right">PAYOUTS (CASH)</th>
                  <th className="is-right">CASH HANDED OVER</th>
                  <th className="is-right">TXNS</th>
                  <th>CONFIRMED AT</th>
                  <th>BANK VERIFICATION</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((h) => (
                  <tr key={h._id}>
                    <td>
                      <strong>{h.agentName}</strong>
                      {h.agentCode && <small>{h.agentCode}</small>}
                    </td>
                    <td>
                      {dateText(h.fromDate)} – {dateText(h.toDate)}
                    </td>
                    <td className="is-right bank-amount">{money(h.collectedCash)}</td>
                    <td className="is-right bank-amount is-negative">{money(h.payoutCash)}</td>
                    <td className="is-right bank-amount">
                      <strong>{money(h.cashInHand)}</strong>
                    </td>
                    <td className="is-right">{h.transactionCount}</td>
                    <td>{formatDateTime(h.confirmedAt)}</td>
                    <td>
                      {h.bankVerified ? (
                        <div className="bhs-verify-cell">
                          <span className="bhs-verified-pill">✓ Verified</span>
                          {h.bankComment && (
                            <span className="bhs-verified-comment">{h.bankComment}</span>
                          )}
                          {h.bankVerifiedAt && (
                            <span className="bhs-verified-time">{formatDateTime(h.bankVerifiedAt)}</span>
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="bhs-approve-btn"
                          onClick={() => handleOpenVerify(h)}
                        >
                          Verify and Approve
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {!loading && filtered.length === 0 && (
                  <tr>
                    <td className="bank-empty" colSpan="8">
                      {search.trim()
                        ? 'No handovers match this agent search.'
                        : 'No cash handovers confirmed yet.'}
                    </td>
                  </tr>
                )}
                {loading && filtered.length === 0 && (
                  <tr>
                    <td className="bank-empty" colSpan="8"><Loader /></td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {verifyingHandover && (
        <div
          className="bhs-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Verify and Approve Cash Handover"
          onClick={(e) => {
            if (e.target === e.currentTarget && !verifySubmitting) {
              setVerifyingHandover(null)
            }
          }}
        >
          <form className="bhs-modal" onSubmit={handleConfirmVerify}>
            <div className="bhs-modal-head">
              <div>
                <h3>Verify and Approve Handover</h3>
                <p>Verify received cash and attach a bank remark</p>
              </div>
              <button
                type="button"
                className="bhs-modal-close"
                disabled={verifySubmitting}
                onClick={() => setVerifyingHandover(null)}
                aria-label="Close modal"
              >
                ✕
              </button>
            </div>

            <div className="bhs-summary-box">
              <div className="bhs-summary-row">
                <span>Agent:</span>
                <strong>{verifyingHandover.agentName}</strong>
              </div>
              <div className="bhs-summary-row">
                <span>Period:</span>
                <strong>
                  {dateText(verifyingHandover.fromDate)} – {dateText(verifyingHandover.toDate)}
                </strong>
              </div>
              <div className="bhs-summary-row">
                <span>Cash Handed Over:</span>
                <strong>{money(verifyingHandover.cashInHand)}</strong>
              </div>
            </div>

            <label className="bhs-comment-label" htmlFor="bhs-verify-comment">
              Bank Verification Comment (Optional)
            </label>
            <textarea
              id="bhs-verify-comment"
              className="bhs-comment-input"
              rows={3}
              maxLength={500}
              placeholder="e.g. Cash counted and verified at counter..."
              value={verifyComment}
              onChange={(e) => setVerifyComment(e.target.value)}
            />

            {verifyError && (
              <p className="bank-error" role="alert" style={{ marginTop: 10, marginBottom: 0 }}>
                {verifyError}
              </p>
            )}

            <div className="bhs-modal-actions">
              <button
                type="button"
                className="bhs-btn-cancel"
                disabled={verifySubmitting}
                onClick={() => setVerifyingHandover(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="bhs-btn-confirm"
                disabled={verifySubmitting}
                onClick={handleConfirmVerify}
              >
                {verifySubmitting ? 'Verifying…' : 'Verify and Approve'}
              </button>
            </div>
          </form>
        </div>
      )}
    </BankShell>
  )
}
