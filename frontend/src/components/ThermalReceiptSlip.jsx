import './ThermalReceiptSlip.css'

const defaultMoney = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

/**
 * 58mm Thermal Transaction Receipt Slip.
 * Edit this component and ThermalReceiptSlip.css to customize the printed receipt design.
 */
export default function ThermalReceiptSlip({
  id = 'thermal-receipt-slip',
  bankName = '—',
  isDuplicate = false,
  isDeposit = true,
  isCash = true,
  receiptNo = '—',
  txDate = '—',
  agentName = '—',
  agentPhone = '',
  customerName = '—',
  customerShop = '',
  customerAcct = '—',
  schemeName = '—',
  amountVal = 0,
  openingBal = 0,
  newBal = 0,
  receiptFields = [],
  money = defaultMoney,
}) {
  const hasBalanceField = receiptFields.some((f) => {
    const fn = (f.field_name || '').toLowerCase()
    return fn.includes('balance') || fn.includes('ledger')
  })
  const hasAmountField = receiptFields.some((f) => {
    const fn = (f.field_name || '').toLowerCase()
    return fn.includes('amount') || fn.includes('mode')
  })

  const renderAmountBlock = (key) => (
    <div key={key} className="thermal-amount-highlight">
      <div className="thermal-row bold large">
        <span className="thermal-label">
          {isDeposit ? 'AMOUNT COLLECTED:' : 'AMOUNT DISBURSED:'}
        </span>
        <span className="thermal-val">
          {money(amountVal)} [{isCash ? 'CASH' : 'TRANSFER'}]
        </span>
      </div>
    </div>
  )

  return (
    <div className="thermal-paper-slip print-area" id={id}>
      <div className="thermal-tear-edge top-tear" />

      <div className="thermal-header">
        <div className="thermal-bank-name">{bankName}</div>
        <div className="thermal-system-tag">Daily Collection System - BILLSR</div>
        {isDuplicate && (
          <div className="thermal-duplicate-badge">*** DUPLICATE RECEIPT ***</div>
        )}
        <div className="thermal-voucher-mode">
          {isDeposit
            ? `COLLECTION RECEIPT (${isCash ? 'CASH RECEIVED' : 'TRANSFER RECEIVED'})`
            : `WITHDRAWAL VOUCHER (${isCash ? 'CASH DISBURSED' : 'TRANSFER DISBURSED'})`}
        </div>
      </div>

      <div className="thermal-divider-dashed" />

      {/* Core Technical Identifiers */}
      <div className="thermal-meta-grid">
        <div className="thermal-row">
          <span className="thermal-label">REC NO:</span>
          <span className="thermal-val bold">{receiptNo}</span>
        </div>
        <div className="thermal-row">
          <span className="thermal-label">DATE/TIME:</span>
          <span className="thermal-val">{txDate}</span>
        </div>
        <div className="thermal-row">
          <span className="thermal-label">AGENT:</span>
          <span className="thermal-val">{agentName}</span>
        </div>
        {agentPhone && (
          <div className="thermal-row">
            <span className="thermal-label">AGENT PHONE:</span>
            <span className="thermal-val">{agentPhone}</span>
          </div>
        )}
      </div>

      <div className="thermal-divider-dashed" />

      {/* Dynamic Scheme Configured Report Fields */}
      <div className="thermal-fields-body">
        {receiptFields.map((field, idx) => {
          const fn = (field.field_name || '').toLowerCase()

          if (
            fn.includes('header') ||
            fn.includes('date') ||
            fn.includes('receipt reference') ||
            fn.includes('disclaimer') ||
            fn.includes('footer')
          ) {
            return null
          }

          if (fn.includes('customer') || fn.includes('shop') || fn.includes('account')) {
            return (
              <div key={idx} className="thermal-block">
                <div className="thermal-row">
                  <span className="thermal-label">CUSTOMER:</span>
                  <span className="thermal-val bold">{customerName}</span>
                </div>
                {customerShop && (
                  <div className="thermal-row muted">
                    <span className="thermal-label">SHOP:</span>
                    <span className="thermal-val">{customerShop}</span>
                  </div>
                )}
                <div className="thermal-row">
                  <span className="thermal-label">ACC / ID:</span>
                  <span className="thermal-val">{customerAcct}</span>
                </div>
              </div>
            )
          }

          if (fn.includes('scheme') || fn.includes('product')) {
            return (
              <div key={idx} className="thermal-row">
                <span className="thermal-label">SCHEME:</span>
                <span className="thermal-val bold">{schemeName}</span>
              </div>
            )
          }

          if (fn.includes('amount') || fn.includes('mode')) {
            return hasBalanceField ? null : renderAmountBlock(idx)
          }

          if (fn.includes('balance') || fn.includes('ledger')) {
            return (
              <div key={idx} className="thermal-balance-block">
                <div className="thermal-row">
                  <span className="thermal-label">OPENING BALANCE:</span>
                  <span className="thermal-val">{money(openingBal)}</span>
                </div>
                {hasAmountField && renderAmountBlock(`amt-${idx}`)}
                <div className="thermal-row bold">
                  <span className="thermal-label">NEW BALANCE:</span>
                  <span className="thermal-val">{money(newBal)}</span>
                </div>
              </div>
            )
          }

          if (fn.includes('agent') || fn.includes('gps')) {
            return null
          }

          return (
            <div key={idx} className="thermal-row">
              <span className="thermal-label">{field.field_name.toUpperCase()}:</span>
              <span className="thermal-val">
                {field.data_type === 'currency'
                  ? money(amountVal)
                  : field.data_type === 'number'
                    ? '1'
                    : 'CONFIRMED'}
              </span>
            </div>
          )
        })}
      </div>

      <div className="thermal-divider-dashed" />

      <div className="thermal-footer">
        <div className="thermal-footer-line bold">TRANSACTION COMPLETED</div>
        <div className="thermal-footer-line">*** Thank you for banking with us! ***</div>
      </div>
      <div className="thermal-tear-edge bottom-tear" />
    </div>
  )
}
