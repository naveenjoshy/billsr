import { formatDateTimeDDMMYYYY } from '../utils/dateFormat'

const defaultMoney = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

/**
 * 58mm Thermal Daily Transaction Ledger Slip.
 * Edit this component to customize the thermal ledger print & preview design.
 */
export default function ThermalLedgerSlip({
  bankName = '',
  selectedDateLabel = '',
  agentName = 'Collection Agent',
  transactions = [],
  groupedTransactions,
  summary = {},
  formatTimeOnly,
  money = defaultMoney,
}) {
  return (
    <div className="thermal-ledger-slip print-area" id="thermal-ledger-slip">
      <div className="thermal-tear-edge top-tear" />

      <div className="thermal-ledger-header">
        <div className="thermal-ledger-bank-name">{bankName.toUpperCase()}</div>
        <div className="thermal-ledger-system-tag">Daily Collection Software • BILLSR</div>
        <div className="thermal-ledger-report-title">*** DAILY ABSTRACT ***</div>
      </div>

      <div className="thermal-ledger-meta">
        <div className="thermal-ledger-meta-row">
          <span>DATE:</span>
          <span>{selectedDateLabel}</span>
        </div>
        <div className="thermal-ledger-meta-row">
          <span>AGENT:</span>
          <span>{agentName}</span>
        </div>
        <div className="thermal-ledger-meta-row">
          <span>PRINTED:</span>
          <span>{formatDateTimeDDMMYYYY(new Date())}</span>
        </div>
      </div>

      <div className="thermal-divider-double" />

      {/* Thermal Transactions Table Grouped by Mode & Cancelled Receipts */}
      {transactions.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '8px 0', fontSize: '10px' }}>
          -- NO TRANSACTIONS RECORDED --
        </div>
      ) : (
        <>
          {/* Cash Section in Thermal */}
          {groupedTransactions.cash.items.length > 0 && (
            <div className="thermal-group-block">
              <div className="thermal-group-header">
                <span>--- CASH TRANSACTIONS [{groupedTransactions.cash.totalCount}] ---</span>
              </div>
              <div className="thermal-tx-table-header">
                <span>TIME</span>
                <span>REC#</span>
                <span>TYP</span>
                <span>MOD</span>
                <span style={{ textAlign: 'right' }}>AMOUNT</span>
              </div>
              <div className="thermal-divider-dashed" />
              {groupedTransactions.cash.items.map((tx) => {
                const isDeposit = (tx.type || 'D') === 'D'
                return (
                  <div key={tx._id} className="thermal-tx-item-block">
                    <div className="thermal-tx-row-primary">
                      <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                      <span>{String(tx.receiptNo || '').slice(-8)}</span>
                      <span>{isDeposit ? 'D' : 'W'}</span>
                      <span>CH</span>
                      <span style={{ textAlign: 'right' }}>
                        {isDeposit ? '+' : '-'}
                        {Number(tx.amount || 0).toFixed(2)}
                      </span>
                    </div>
                    <div className="thermal-tx-row-sub">
                      {tx.customer?.slice(0, 20)} ({tx.accountNo || '—'})
                    </div>
                  </div>
                )
              })}
              <div className="thermal-divider-dashed" />
              <div className="thermal-group-subtotal">
                <div className="thermal-sum-row bold">
                  <span>CASH SUB-TOTAL:</span>
                  <span>{money(groupedTransactions.cash.net)}</span>
                </div>
                <div className="thermal-sum-row">
                  <span>  Receipts ({groupedTransactions.cash.receiptCount}):</span>
                  <span>+{money(groupedTransactions.cash.receipts)}</span>
                </div>
                {groupedTransactions.cash.paymentCount > 0 && (
                  <div className="thermal-sum-row">
                    <span>  Payments ({groupedTransactions.cash.paymentCount}):</span>
                    <span>-{money(groupedTransactions.cash.payments)}</span>
                  </div>
                )}
              </div>
              <div className="thermal-divider-double" />
            </div>
          )}

          {/* Transfer Section in Thermal */}
          {groupedTransactions.transfer.items.length > 0 && (
            <div className="thermal-group-block">
              <div className="thermal-group-header">
                <span>--- TRANSFER TRANSACTIONS [{groupedTransactions.transfer.totalCount}] ---</span>
              </div>
              <div className="thermal-tx-table-header">
                <span>TIME</span>
                <span>REC#</span>
                <span>TYP</span>
                <span>MOD</span>
                <span style={{ textAlign: 'right' }}>AMOUNT</span>
              </div>
              <div className="thermal-divider-dashed" />
              {groupedTransactions.transfer.items.map((tx) => {
                const isDeposit = (tx.type || 'D') === 'D'
                return (
                  <div key={tx._id} className="thermal-tx-item-block">
                    <div className="thermal-tx-row-primary">
                      <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                      <span>{String(tx.receiptNo || '').slice(-8)}</span>
                      <span>{isDeposit ? ' D' : ' W'}</span>
                      <span>TR</span>
                      <span style={{ textAlign: 'right' }}>
                        {isDeposit ? '+' : '-'}
                        {Number(tx.amount || 0).toFixed(2)}
                      </span>
                    </div>
                    <div className="thermal-tx-row-sub">
                      {tx.customer?.slice(0, 20)} ({tx.accountNo || '—'})
                    </div>
                  </div>
                )
              })}
              <div className="thermal-divider-dashed" />
              <div className="thermal-group-subtotal">
                <div className="thermal-sum-row bold">
                  <span>TRANSFER SUB-TOTAL:</span>
                  <span>{money(groupedTransactions.transfer.net)}</span>
                </div>
                <div className="thermal-sum-row">
                  <span>  Receipts ({groupedTransactions.transfer.receiptCount}):</span>
                  <span>+{money(groupedTransactions.transfer.receipts)}</span>
                </div>
                {groupedTransactions.transfer.paymentCount > 0 && (
                  <div className="thermal-sum-row">
                    <span>  Payments ({groupedTransactions.transfer.paymentCount}):</span>
                    <span>-{money(groupedTransactions.transfer.payments)}</span>
                  </div>
                )}
              </div>
              <div className="thermal-divider-double" />
            </div>
          )}

          {/* Cancelled Section in Thermal */}
          {groupedTransactions.cancelled.items.length > 0 && (
            <div className="thermal-group-block is-cancelled">
              <div className="thermal-group-header">
                <span>--- CANCELLED RECEIPTS [{groupedTransactions.cancelled.totalCount}] ---</span>
              </div>
              <div className="thermal-tx-table-header">
                <span>TIME</span>
                <span>REC#</span>
                <span>TYP</span>
                <span>MOD</span>
                <span style={{ textAlign: 'right' }}>AMOUNT</span>
              </div>
              <div className="thermal-divider-dashed" />
              {groupedTransactions.cancelled.items.map((tx) => {
                const isDeposit = (tx.type || 'D') === 'D'
                const isCash = (tx.mode || 'C') === 'C'
                return (
                  <div key={tx._id} className="thermal-tx-item-block">
                    <div className="thermal-tx-row-primary">
                      <span>{formatTimeOnly(tx.transactTime || tx.at)}</span>
                      <span>{String(tx.receiptNo || '').slice(-8)}</span>
                      <span>{isDeposit ? ' D' : ' W'}</span>
                      <span>{isCash ? ' CH' : ' TR'}</span>
                      <span style={{ textAlign: 'right' }}>
                        {isDeposit ? '+' : '-'}
                        {Number(tx.amount || 0).toFixed(2)}
                      </span>
                    </div>
                    <div className="thermal-tx-row-sub">
                      {tx.customer?.slice(0, 20)} ({tx.accountNo || '—'})
                    </div>
                    <div className="thermal-tx-cancelled-tag">
                      ** CANCELLED: {tx.notes || 'CANCELLED'} **
                    </div>
                  </div>
                )
              })}
              <div className="thermal-divider-dashed" />
              <div className="thermal-group-subtotal">
                <div className="thermal-sum-row bold">
                  <span>CANCELLED SUB-TOTAL:</span>
                  <span>{money(groupedTransactions.cancelled.total)}</span>
                </div>
                <div className="thermal-sum-row">
                  <span>  Cancelled Receipts ({groupedTransactions.cancelled.receiptCount}):</span>
                  <span>{money(groupedTransactions.cancelled.receipts)}</span>
                </div>
                {groupedTransactions.cancelled.paymentCount > 0 && (
                  <div className="thermal-sum-row">
                    <span>  Cancelled Payments ({groupedTransactions.cancelled.paymentCount}):</span>
                    <span>{money(groupedTransactions.cancelled.payments)}</span>
                  </div>
                )}
              </div>
              <div className="thermal-divider-double" />
            </div>
          )}
        </>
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
        <span>Generated By Billsr</span>
        <span>*** END OF DAILY REPORT ***</span>
      </div>

      <div className="thermal-tear-edge bottom-tear" />
    </div>
  )
}
