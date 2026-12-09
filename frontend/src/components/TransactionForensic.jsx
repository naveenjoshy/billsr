import { money } from './bankShellUtils'
import './TransactionForensic.css'

const formatTime = (value) => {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  })
}

export default function TransactionForensic({
  transaction,
  onClose,
  title = 'Transaction Forensic History',
  closeLabel = 'Close Audit Pane',
}) {
  if (!transaction) return null

  const timeValue = transaction.transactTime || transaction.collectDate
  const hasAmount = typeof transaction.amount === 'number' && Number.isFinite(transaction.amount)
  const sign = transaction.type === 'W' ? '-' : '+'
  const formattedDelta = hasAmount ? `${sign}${money(transaction.amount)}` : '—'

  const isCancelled = transaction.status === 'C'
  const isPending = transaction.status === 'P'

  return (
    <div className="forensic-overlay" role="presentation" onClick={onClose}>
      <div
        className="forensic-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="forensic-title"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="forensic-header">
          <div className="forensic-header-title">
            <svg
              className="forensic-header-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
              <line x1="8" y1="11" x2="14" y2="11" />
              <line x1="8" y1="8" x2="14" y2="8" />
              <line x1="8" y1="14" x2="12" y2="14" />
            </svg>
            <h2 id="forensic-title">{title}</h2>
          </div>
          <button
            type="button"
            className="forensic-close-btn"
            onClick={onClose}
            aria-label={`Close ${title}`}
          >
            ✕
          </button>
        </header>

        {/* Content Body */}
        <div className="forensic-body">
          <div className="forensic-meta-row">
            <div className="forensic-txn-id">{transaction.transactId || '—'}</div>
            {transaction.receiptNo && (
              <div className="forensic-chain-badge">Receipt #{transaction.receiptNo}</div>
            )}
          </div>

          {/* Timeline */}
          <div className="forensic-timeline">
            {/* Step 1: Terminal Transmission */}
            <div className="forensic-step">
              <div className="forensic-step-indicator">
                <span className="forensic-node node-green" />
                <span className="forensic-line" />
              </div>
              <div className="forensic-step-content">
                <h4 className="forensic-step-title">{formatTime(timeValue)} - Transaction</h4>
                <p className="forensic-step-desc">
                  Captured by Agent <strong>{transaction.agentName || '—'}</strong>
                  {transaction.agentCode ? ` (${transaction.agentCode})` : ''}.
                </p>
              </div>
            </div>

            {/* Step 2: Core Ledger Write */}
            <div className="forensic-step">
              <div className="forensic-step-indicator">
                <span className="forensic-node node-indigo" />
                {(isCancelled || isPending) && <span className="forensic-line" />}
              </div>
              <div className="forensic-step-content">
                <h4 className="forensic-step-title">Core Ledger Write</h4>
                <p className="forensic-step-desc">
                  Balance delta{' '}
                  <strong className={transaction.type === 'W' ? 'delta-neg' : 'delta-pos'}>
                    {formattedDelta}
                  </strong>
                  {transaction.openingBal != null && transaction.newBalance != null && (
                    <>
                      {' '}({money(transaction.openingBal)} → {money(transaction.newBalance)})
                    </>
                  )}
                  .
                </p>
              </div>
            </div>

            {/* Step 3: Reversal / Pending Event (if applicable) */}
            {isCancelled && (
              <div className="forensic-step">
                <div className="forensic-step-indicator">
                  <span className="forensic-node node-red" />
                </div>
                <div className="forensic-step-content">
                  <h4 className="forensic-step-title text-red">Reversal & Cancellation Sign-off</h4>
                  <p className="forensic-step-desc">
                    {transaction.reviewedBy && (
                      <>
                        Reviewed by <strong>{transaction.reviewedBy}</strong>.{' '}
                      </>
                    )}
                    {transaction.cancellationReason && (
                      <>
                        Reason: "<em>{transaction.cancellationReason}</em>".
                      </>
                    )}
                  </p>
                </div>
              </div>
            )}

            {isPending && (
              <div className="forensic-step">
                <div className="forensic-step-indicator">
                  <span className="forensic-node node-amber" />
                </div>
                <div className="forensic-step-content">
                  <h4 className="forensic-step-title text-amber">Pending Cancellation Flagged</h4>
                  <p className="forensic-step-desc">
                    {transaction.cancellationReason && (
                      <>
                        Reason: "<em>{transaction.cancellationReason}</em>".{' '}
                      </>
                    )}
                    Transaction amount locked pending administrative review.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <footer className="forensic-footer">
          <button type="button" className="forensic-close-action" onClick={onClose}>
            {closeLabel}
          </button>
        </footer>
      </div>
    </div>
  )
}
