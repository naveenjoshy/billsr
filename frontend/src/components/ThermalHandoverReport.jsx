import { formatDateTimeDDMMYYYY } from '../utils/dateFormat'

const defaultMoney = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

/**
 * 58mm Thermal Cash Handover Report (used for both live report & print).
 * Edit this component to customize the handover report layout and print fields.
 */
export default function ThermalHandoverReport({
  printRef,
  report,
  summary = {},
  displayDate,
  money = defaultMoney,
}) {
  if (!report) return null

  return (
    <div ref={printRef} className="ahp-print-area">
      {/* Thermal header — only visible in print */}
      <div className="ahp-thermal-header">
        <div className="ahp-thermal-bank">{summary.bankName ?? ''}</div>
        <div className="ahp-thermal-title">{report.title}</div>
        <div className="ahp-thermal-meta">
          <span>Agent: {summary.agentName ?? '—'}</span>
        </div>
        <div className="ahp-thermal-period">
          Period: {report.periodFrom} to {report.periodTo}
        </div>
        <div className="ahp-thermal-divider">────────────────────────</div>
      </div>

      {/* Summary table (shown on screen too) */}
      <div className="ahp-summary">
        {/* Collections */}
        <div className="ahp-section-label">Total Collected</div>
        <div className="ahp-row">
          <span className="ahp-row-label">Cash:</span>
          <span className="ahp-row-value ahp-green">{money(report.collected.cash)}</span>
        </div>
        <div className="ahp-row">
          <span className="ahp-row-label">Transfer:</span>
          <span className="ahp-row-value ahp-green">{money(report.collected.transfer)}</span>
        </div>
        <div className="ahp-row ahp-row-total">
          <span className="ahp-row-label">Total:</span>
          <span className="ahp-row-value">{money(report.collected.total)}</span>
        </div>

        <div className="ahp-divider" />

        {/* Payouts */}
        <div className="ahp-section-label">Total Payout</div>
        <div className="ahp-row">
          <span className="ahp-row-label">Cash:</span>
          <span className="ahp-row-value ahp-red">{money(report.payouts.cash)}</span>
        </div>
        <div className="ahp-row">
          <span className="ahp-row-label">Transfer:</span>
          <span className="ahp-row-value ahp-red">{money(report.payouts.transfer)}</span>
        </div>
        <div className="ahp-row ahp-row-total">
          <span className="ahp-row-label">Total:</span>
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
          <span className="ahp-cih-label">Total Cash Handing Over</span>
          <span className="ahp-cih-value">{money(report.cashInHand)}</span>
        </div>

        <div className="ahp-divider" />

        {/* Tx count */}
        <div className="ahp-row ahp-row-meta">
          <span className="ahp-row-label">No. of Transactions:</span>
          <span className="ahp-row-value">{report.transactionCount}</span>
        </div>
      </div>

      {/* Signature block */}
      <div className="ahp-signature-block">
        <div className="ahp-sig-row">
          <div className="ahp-sig-col">
            <div className="ahp-sig-line" />
            <div className="ahp-sig-label">Agent Signature</div><br />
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
  )
}
