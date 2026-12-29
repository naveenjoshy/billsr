import { money as defaultMoney } from '../utils/money'
import { formatDateTimeDDMMYYYY } from '../utils/dateFormat'

/**
 * 58mm Thermal Customer Statement Slip (ESC/POS roll print layout).
 * Edit this component to customize the printed customer statement design.
 */
export default function ThermalCustomerStatementSlip({
  reportData,
  agentName = '—',
  money = defaultMoney,
}) {
  if (!reportData) return null

  return (
    <div className="print-area">
      <div className="thermal-print-slip">
        <div className="tp-center tp-bank">{reportData.bank?.name || '—'}</div>
        <div className="tp-center tp-branch">Daily Collection Software • BILLSR</div>
        <div className="tp-divider">================================</div>
        <div className="tp-center tp-title">CUSTOMER ACCOUNT STATEMENT</div>
        <div className="tp-divider">--------------------------------</div>
        <div className="tp-row">
          <span>CUSTOMER:</span>
          <strong>{reportData.customer?.name}</strong>
        </div>
        {reportData.customer?.shopName && (
          <div className="tp-row">
            <span>SHOP:</span>
            <span>{reportData.customer?.shopName}</span>
          </div>
        )}
        <div className="tp-row">
          <span>ACCOUNT:</span>
          <span>{reportData.customer?.accountNo}</span>
        </div>
        <div className="tp-row">
          <span>PHONE:</span>
          <span>{reportData.customer?.phone}</span>
        </div>
        <div className="tp-row">
          <span>AGENT:</span>
          <span>{reportData.agent?.name || agentName || '—'}</span>
        </div>
        <div className="tp-row">
          <span>PERIOD:</span>
          <strong>{reportData.period?.label}</strong>
        </div>
        <div className="tp-divider">--------------------------------</div>
        <div className="tp-row tp-bold">
          <span>OPENING BAL:</span>
          <span>{money(reportData.openingBalance)}</span>
        </div>
        <div className="tp-divider">================================</div>
        <div className="tp-row tp-bold">
          <span>DATE/REC</span>
          <span>CR/DR</span>
          <span>AMT</span>
          <span>BAL</span>
        </div>
        <div className="tp-divider">--------------------------------</div>

        {reportData.transactions?.map((tx) => (
          <div key={tx._id} className="tp-tx-block">
            <div className="tp-row">
              <span>{tx.date}</span>
              <span>
                {tx.type} ({tx.mode[0]})
              </span>
              <span>₹{tx.amount}</span>
              <span>₹{tx.runningBalance}</span>
            </div>
            <div className="tp-tx-sub">
              #{tx.receiptNo} • {tx.scheme}
            </div>
          </div>
        ))}

        <div className="tp-divider">================================</div>
        <div className="tp-center tp-bold">FINANCIAL TOTALS</div>
        <div className="tp-divider">--------------------------------</div>
        <div className="tp-row">
          <span>Cash Receipts:</span>
          <span>{money(reportData.summary?.receipts?.cash)}</span>
        </div>
        <div className="tp-row">
          <span>Transfer Receipts:</span>
          <span>{money(reportData.summary?.receipts?.transfer)}</span>
        </div>
        <div className="tp-row tp-bold">
          <span>TOTAL RECEIPTS (CR):</span>
          <span>{money(reportData.summary?.receipts?.total)}</span>
        </div>
        <div className="tp-divider">--------------------------------</div>
        <div className="tp-row">
          <span>Cash Payments:</span>
          <span>{money(reportData.summary?.payments?.cash)}</span>
        </div>
        <div className="tp-row">
          <span>Transfer Payments:</span>
          <span>{money(reportData.summary?.payments?.transfer)}</span>
        </div>
        <div className="tp-row tp-bold">
          <span>TOTAL PAYMENTS (DR):</span>
          <span>{money(reportData.summary?.payments?.total)}</span>
        </div>
        <div className="tp-divider">--------------------------------</div>
        <div className="tp-row">
        </div>
        {reportData.summary?.resetAmount > 0 && (
          <div className="tp-row">
            <span>Reset at start of month:</span>
            <span>-{money(reportData.summary.resetAmount)}</span>
          </div>
        )}
        <div className="tp-row tp-bold tp-closing">
          <span>CLOSING BAL:</span>
          <span>{money(reportData.summary?.closingBalance)}</span>
        </div>
        <div className="tp-divider">================================</div>
        <div className="tp-center">Generated: {formatDateTimeDDMMYYYY(new Date())}</div>
        <div className="tp-center">*** CUSTOMER COPY ***</div>
        <div className="tp-cut-space" />
      </div>
    </div>
  )
}
