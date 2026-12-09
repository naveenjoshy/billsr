import './MonthlyConsolidatedReport.css'

const defaultMoney = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

/**
 * Monthly Report modal + printable sheet.
 * Supports:
 * 1. Consolidated Report (A4 Portrait with scheme-wise totals & manual entry columns)
 * 2. Detailed Report (A3 Landscape with Dates on top, Customer Name & Account No on left,
 *    collected amount per scheme and daily total per cell)
 */
export default function MonthlyConsolidatedReport({
  report,
  reportType = 'consolidated',
  onReportTypeChange,
  loading = false,
  selectedMonth,
  selectedAgentId = 'all',
  agents = [],
  selectedSchemeId = 'all',
  schemes = [],
  onFilterChange,
  onClose,
  money = defaultMoney,
}) {
  if (!report && !loading) return null

  const availableMonths = Array.isArray(report?.availableMonths) ? report.availableMonths : []
  const isDetailed = reportType === 'detailed'
  const detailedDays = Array.isArray(report?.detailedDays) ? report.detailedDays : []
  const dailyTotals = report?.dailyTotals || {}

  const handlePrint = () => {
    document.body.classList.add('printing-monthly-report')
    const cleanup = () => {
      document.body.classList.remove('printing-monthly-report')
      window.removeEventListener('afterprint', cleanup)
    }
    window.addEventListener('afterprint', cleanup)
    window.print()
    setTimeout(cleanup, 1000)
  }

  const rows = Array.isArray(report?.rows) ? report.rows : []

  return (
    <div
      className="mcr-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Monthly Consolidated Report"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="mcr-modal">
        <div className="mcr-modal-toolbar">
          <div>
            <h2 className="mcr-modal-title">
              {isDetailed ? 'Monthly Detailed Report' : 'Monthly Consolidated Report'}
              {report?.monthLabel ? ` — ${report.monthLabel}` : ''}
            </h2>
            <p className="mcr-modal-sub">
              {isDetailed
                ? 'A3 Landscape: daily collection breakdown per customer & scheme'
                : 'A4 Portrait: scheme-wise totals and manual entry columns'}
            </p>
          </div>
          <div className="mcr-toolbar-actions">
            {onReportTypeChange && (
              <select
                className="mcr-filter-select"
                aria-label="Report Type"
                value={reportType}
                disabled={loading}
                onChange={(e) => onReportTypeChange(e.target.value)}
              >
                <option value="consolidated">1. Consolidated Report</option>
                <option value="detailed">2. Detailed Report</option>
              </select>
            )}
            <select
              className="mcr-filter-select"
              aria-label="Select Month and Year"
              value={report?.month || selectedMonth || ''}
              disabled={loading || availableMonths.length === 0}
              onChange={(e) =>
                onFilterChange?.({
                  month: e.target.value,
                  agentId: selectedAgentId,
                  schemeId: selectedSchemeId,
                })
              }
            >
              {availableMonths.length === 0 ? (
                <option value="">No months with transactions</option>
              ) : (
                availableMonths.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))
              )}
            </select>
            <select
              className="mcr-filter-select"
              aria-label="Filter by Agent"
              value={selectedAgentId}
              disabled={loading}
              onChange={(e) =>
                onFilterChange?.({
                  month: report?.month || selectedMonth,
                  agentId: e.target.value,
                  schemeId: selectedSchemeId,
                })
              }
            >
              <option value="all">All Agents</option>
              {agents.map((a) => (
                <option key={a._id} value={a._id}>
                  {a.name}
                </option>
              ))}
            </select>
            <select
              className="mcr-filter-select"
              aria-label="Filter by Scheme"
              value={selectedSchemeId}
              disabled={loading}
              onChange={(e) =>
                onFilterChange?.({
                  month: report?.month || selectedMonth,
                  agentId: selectedAgentId,
                  schemeId: e.target.value,
                })
              }
            >
              <option value="all">All Schemes</option>
              {schemes.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button type="button" className="mcr-btn-print" onClick={handlePrint} disabled={loading || !report}>
              {loading ? 'Loading…' : isDetailed ? 'Print Report' : 'Print Report'}
            </button>
            <button type="button" className="mcr-btn-close" onClick={onClose} aria-label="Close report">
              ✕
            </button>
          </div>
        </div>

        <div className="mcr-sheet-viewport">
          <div className={`mcr-a4-sheet monthly-a4-print-area ${isDetailed ? 'is-detailed' : ''}`}>
            <header className="mcr-sheet-header">
              <div className="mcr-bank-name">{report?.bankName || '—'}</div>
              <div className="mcr-report-heading">
                {isDetailed ? 'MONTHLY DETAILED COLLECTION REPORT' : 'MONTHLY CONSOLIDATED COLLECTION REPORT'}
              </div>
              <div className="mcr-report-meta">
                <span>Period: <strong>{report?.monthLabel || '—'}</strong></span>
                <span>Agent: <strong>{report?.agentName || 'All Agents'}</strong></span>
                <span>Scheme: <strong>{report?.schemeName || 'All Schemes'}</strong></span>
                <span>Customers: <strong>{rows.length}</strong></span>
                <span>Grand Total: <strong>{money(report?.grandTotal || 0)}</strong></span>
              </div>
            </header>

            {isDetailed ? (
              <table className="mcr-table mcr-detailed-table">
                <thead>
                  <tr>
                    <th className="col-sno">S.No</th>
                    <th className="col-det-cust">Customer &amp; Account No</th>
                    {detailedDays.map((d) => (
                      <th key={d.dateKey} className="col-det-day">
                        {d.dayLabel}
                      </th>
                    ))}
                    <th className="col-det-total">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={detailedDays.length + 3} className="mcr-empty-cell">
                        Generating report…
                      </td>
                    </tr>
                  ) : rows.length === 0 || detailedDays.length === 0 ? (
                    <tr>
                      <td colSpan={detailedDays.length + 3} className="mcr-empty-cell">
                        No completed transactions recorded for {report?.monthLabel || 'selected period'}.
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => (
                      <tr key={row.customerId}>
                        <td className="col-sno">{row.serialNumber}</td>
                        <td className="col-det-cust">
                          <div className="mcr-det-cust-name">{row.customerName}</div>
                          <div className="mcr-det-acct">{row.accountNo}</div>
                        </td>
                        {detailedDays.map((d) => {
                          const dayData = row.daily?.[d.dateKey]
                          if (!dayData) {
                            return (
                              <td key={d.dateKey} className="col-det-day is-empty">
                                —
                              </td>
                            )
                          }
                          return (
                            <td key={d.dateKey} className="col-det-day">
                              {money(dayData.total)}
                            </td>
                          )
                        })}
                        <td className="col-det-total">{money(row.totalCollected)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
                {!loading && rows.length > 0 && detailedDays.length > 0 && (
                  <tfoot>
                    <tr>
                      <td colSpan={2} className="mcr-foot-label">DAY TOTAL</td>
                      {detailedDays.map((d) => {
                        const rawDt = dailyTotals[d.dateKey]
                        const dt =
                          typeof rawDt === 'number'
                            ? { cash: 0, transfer: 0, total: rawDt }
                            : (rawDt || { cash: 0, transfer: 0, total: 0 })
                        return (
                          <td key={d.dateKey} className="col-det-day mcr-foot-total">
                            <div className="mcr-det-cell">
                              <div className="mcr-det-scheme">
                                <span>C:</span>
                                <strong>{money(dt.cash ?? 0)}</strong>
                              </div>
                              <div className="mcr-det-scheme">
                                <span>T:</span>
                                <strong>{money(dt.transfer ?? 0)}</strong>
                              </div>
                              <div className="mcr-det-day-total">
                                <span>Total:</span>
                                <strong>{money(dt.total ?? 0)}</strong>
                              </div>
                            </div>
                          </td>
                        )
                      })}
                      <td className="col-det-total mcr-foot-total">
                        <div className="mcr-det-cell">
                          <div className="mcr-det-scheme">
                            <span>C:</span>
                            <strong>{money(report?.grandCashTotal ?? 0)}</strong>
                          </div>
                          <div className="mcr-det-scheme">
                            <span>T:</span>
                            <strong>{money(report?.grandTransferTotal ?? 0)}</strong>
                          </div>
                          <div className="mcr-det-day-total">
                            <span>Total:</span>
                            <strong>{money(report?.grandTotal ?? 0)}</strong>
                          </div>
                        </div>
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            ) : (
              <table className="mcr-table">
                <thead>
                  <tr>
                    <th className="col-sno">S.No</th>
                    <th className="col-cust">Customer Name</th>
                    <th className="col-acct">Account No</th>
                    <th className="col-collect">Collect Balance (Scheme &amp; Total)</th>
                    <th className="col-manual">Adjusted Amt</th>
                    <th className="col-manual">Receipt No</th>
                    <th className="col-manual">Commission Amt</th>
                    <th className="col-manual">Balance</th>
                    <th className="col-remarks">Remarks</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={9} className="mcr-empty-cell">
                        Generating report…
                      </td>
                    </tr>
                  ) : rows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="mcr-empty-cell">
                        No completed transactions recorded for {report?.monthLabel || 'selected period'}.
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => (
                      <tr key={row.customerId}>
                        <td className="col-sno">{row.serialNumber}</td>
                        <td className="col-cust">{row.customerName}</td>
                        <td className="col-acct">{row.accountNo}</td>
                        <td className="col-collect">
                          <div className="mcr-scheme-list">
                            {row.schemes.map((s) => (
                              <div key={s.schemeId} className="mcr-scheme-line">
                                <span className="mcr-scheme-name">{s.schemeName}:</span>
                                <span className="mcr-scheme-amt">{money(s.collected)}</span>
                              </div>
                            ))}
                            <div className="mcr-scheme-total">
                              <span>Total:</span>
                              <span>{money(row.totalCollected)}</span>
                            </div>
                          </div>
                        </td>
                        <td className="col-manual mcr-write-cell">&nbsp;</td>
                        <td className="col-manual mcr-write-cell">&nbsp;</td>
                        <td className="col-manual mcr-write-cell">&nbsp;</td>
                        <td className="col-manual mcr-write-cell">&nbsp;</td>
                        <td className="col-remarks mcr-write-cell">&nbsp;</td>
                      </tr>
                    ))
                  )}
                </tbody>
                {!loading && rows.length > 0 && (
                  <tfoot>
                    <tr>
                      <td colSpan={3} className="mcr-foot-label">GRAND TOTAL</td>
                      <td className="col-collect mcr-foot-total">{money(report?.grandTotal || 0)}</td>
                      <td className="col-manual">&nbsp;</td>
                      <td className="col-manual">&nbsp;</td>
                      <td className="col-manual">&nbsp;</td>
                      <td className="col-manual">&nbsp;</td>
                      <td className="col-remarks">&nbsp;</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            )}

            <footer className="mcr-sheet-footer">
              <div>Prepared By: ______________________</div>
              <div>Verified By: ______________________</div>
              <div>Date: _______________</div>
            </footer>
          </div>
        </div>
      </div>
    </div>
  )
}
