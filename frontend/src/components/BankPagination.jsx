import './BankPagination.css'

/**
 * Shared bank-page footer, styled to match the transaction ledger pagination.
 * Renders the summary text on the left and First / Prev / Page X of Y / Next / Last on the right.
 */
export default function BankPagination({ summary, page, totalPages, onPageChange }) {
  const pages = Math.max(1, totalPages || 1)
  const atFirst = page <= 1
  const atLast = page >= pages

  return (
    <div className="bank-pg-bar">
      <div className="bank-pg-summary">{summary}</div>

      <div className="bank-pg-nav">
        <button type="button" className="bank-pg-btn" disabled={atFirst} onClick={() => onPageChange(1)} title="First Page">
          |◀
        </button>
        <button type="button" className="bank-pg-btn" disabled={atFirst} onClick={() => onPageChange(page - 1)} title="Previous Page">
          ◀
        </button>
        <span className="bank-pg-indicator">Page {page} of {pages}</span>
        <button type="button" className="bank-pg-btn" disabled={atLast} onClick={() => onPageChange(page + 1)} title="Next Page">
          ▶
        </button>
        <button type="button" className="bank-pg-btn" disabled={atLast} onClick={() => onPageChange(pages)} title="Last Page">
          ▶|
        </button>
      </div>
    </div>
  )
}
