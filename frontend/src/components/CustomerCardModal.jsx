import succPrinterIcon from '../assets/agent/succ-printer.svg'
import './CustomerCardModal.css'

const formatMoney = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

export default function CustomerCardModal({
  customer,
  onClose,
  onStatement,
  onEdit,
  onTransact,
  onPrintQr,
}) {
  if (!customer) return null

  const isApproved = customer.isApproved !== false && customer.status !== 'P'

  const enrolledSchemes =
    customer.enrolledSchemes && customer.enrolledSchemes.length > 0
      ? customer.enrolledSchemes
      : [
          {
            _id: 'default',
            name: 'Daily Pigmy',
            balance: customer.balance ?? 0,
            monthlyTarget: 15000,
          },
        ]

  const totalTarget = enrolledSchemes.reduce(
    (sum, s) => sum + Number(s.monthlyTarget ?? 15000),
    0,
  )

  return (
    <div className="agent-cust-modal-backdrop" onClick={onClose}>
      <div
        className="agent-cust-modal-card cust-card-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cust-card-modal-title"
      >
        <div className="modal-header">
          <div className="cust-card-head-row">
            <div className="customer-avatar">
              {(customer.name || 'C').charAt(0).toUpperCase()}
            </div>
            <div>
              <h3 id="cust-card-modal-title" className="modal-title">
                {customer.name}
              </h3>
              <span className="modal-subtitle">
                {customer.shopName || 'Individual Account'} • {customer.accountNo}
              </span>
              {customer.phone && (
                <span className="cust-card-phone">📞 {customer.phone}</span>
              )}
              {!isApproved && (
                <span className="cust-card-pending-badge">
                  Pending Approval — Transactions locked until bank approves
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close customer card"
          >
            ✕
          </button>
        </div>

        <div className="cust-card-metrics">
          <div className="cust-card-metric-row">
            <span>Total Deposit :</span>
            <strong>{formatMoney(customer.stats?.totalDeposits || 0)}</strong>
          </div>
          <div className="cust-card-metric-row">
            <span>Total Withdrawal :</span>
            <strong>{formatMoney(customer.stats?.totalWithdrawals || 0)}</strong>
          </div>
          <div className="cust-card-metric-row">
            <span>Balance :</span>
            <strong className="text-emerald">
              {formatMoney(customer.totalBalance ?? customer.balance)}
            </strong>
          </div>
          <div className="cust-card-metric-row">
            <span>Collection :</span>
            <strong>{formatMoney(customer.stats?.monthCollections || 0)}</strong>
          </div>
          <div className="cust-card-metric-row">
            <span>Target :</span>
            <strong>{formatMoney(totalTarget)} / mo</strong>
          </div>
        </div>

        <div className="cust-card-schemes">
          <span className="schemes-label">Enrolled Schemes</span>
          <div className="cust-card-scheme-list">
            {enrolledSchemes.map((s) => (
              <div key={s._id || s.schemeId} className="cust-card-scheme-row">
                <span className="cust-card-scheme-name">{s.name || s.schemeName}</span>
                <div className="cust-card-scheme-nums">
                  <span>
                    Bal: <strong>{formatMoney(s.balance)}</strong>
                  </span>
                  <span>
                    Target: <strong>{formatMoney(s.monthlyTarget ?? 15000)}</strong>
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="cust-card-actions">
          <button
            type="button"
            className="customer-btn btn-statement"
            onClick={() => onStatement(customer)}
          >
            <span>Statement</span>
          </button>

          <button
            type="button"
            className="customer-btn btn-edit"
            onClick={() => onEdit(customer)}
          >
            <span>Edit</span>
          </button>

          <button
            type="button"
            className="customer-btn btn-transact"
            disabled={!isApproved}
            title={!isApproved ? 'Transactions permitted only after bank approval' : 'Make New Transaction'}
            onClick={() => onTransact(customer)}
          >
            <span>Transaction</span>
          </button>

          <button
            type="button"
            className="customer-btn btn-qr-reprint"
            onClick={() => onPrintQr(customer)}
          >
            <img src={succPrinterIcon} alt="" width="15" height="15" />
            <span>Print QR</span>
          </button>
        </div>
      </div>
    </div>
  )
}
