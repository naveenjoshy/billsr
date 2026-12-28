import { money as defaultMoney } from '../utils/money'
import './ThermalReceiptSlip.css'

const fieldName = (f) => (f.field_name || '').toLowerCase()
const isTargetField = (fn) => fn.includes('target')
const isPreviousBalanceField = (fn) => fn.includes('previous') || fn.includes('opening')
const isPhoneField = (fn) => fn.includes('phone') || fn.includes('mobile') || fn.includes('contact')

/**
 * 58mm Thermal Transaction Receipt Slip.
 * Rows are printed only for the fields configured on the scheme (receipt_config.fields).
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
  bankPhone = '',
  customerName = '—',
  customerShop = '',
  customerAcct = '—',
  schemeName = '—',
  amountVal = 0,
  openingBal = 0,
  newBal = 0,
  monthlyTarget = null,
  receiptFields = [],
  money = defaultMoney,
}) {
  const names = receiptFields.map(fieldName)
  const has = (test) => names.some(test)

  // Generic balance field: prints the opening / new balance block.
  const hasBalanceField = has(
    (fn) => (fn.includes('balance') || fn.includes('ledger')) && !isTargetField(fn) && !isPreviousBalanceField(fn),
  )
  const hasAmountField = has((fn) => fn.includes('amount') || fn.includes('mode'))
  const hasReceiptNoField = has((fn) => fn.includes('receipt') && !fn.includes('amount'))
  const hasDateField = has((fn) => fn.includes('date') || fn.includes('time'))
  const hasAgentField = has((fn) => (fn.includes('agent') || fn.includes('gps')) && !isPhoneField(fn))

  const balanceToTarget = monthlyTarget == null ? null : Math.max(monthlyTarget - newBal, 0)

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
        <div className="thermal-system-tag">BANK PHONE: {bankPhone || '—'}</div>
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

      {/* Agent and bank phone always print; other identifiers only when the scheme configures them */}
      <div className="thermal-meta-grid">
        {hasReceiptNoField && (
          <div className="thermal-row">
            <span className="thermal-label">REC NO:</span>
            <span className="thermal-val bold">{receiptNo}</span>
          </div>
        )}
        {hasDateField && (
          <div className="thermal-row">
            <span className="thermal-label">DATE/TIME:</span>
            <span className="thermal-val">{txDate}</span>
          </div>
        )}
        {hasAgentField && (
          <div className="thermal-row">
            <span className="thermal-label">AGENT:</span>
            <span className="thermal-val">{agentName}</span>
          </div>
        )}
        <div className="thermal-row">
          <span className="thermal-label">AGENT PHONE:</span>
          <span className="thermal-val">{agentPhone || '—'}</span>
        </div>
      </div>

      <div className="thermal-divider-dashed" />

      {/* Dynamic Scheme Configured Report Fields */}
      <div className="thermal-fields-body">
        {receiptFields.map((field, idx) => {
          const fn = fieldName(field)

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

          if (isTargetField(fn)) {
            const isRemaining = fn.includes('remaining')
            const value = isRemaining ? balanceToTarget : monthlyTarget
            return (
              <div key={idx} className="thermal-row">
                <span className="thermal-label">{isRemaining ? 'BALANCE TO TARGET:' : 'MONTHLY TARGET:'}</span>
                <span className="thermal-val">{value == null ? '—' : money(value)}</span>
              </div>
            )
          }

          if (isPreviousBalanceField(fn)) {
            return (
              <div key={idx} className="thermal-row">
                <span className="thermal-label">PREVIOUS BALANCE:</span>
                <span className="thermal-val">{money(openingBal)}</span>
              </div>
            )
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
