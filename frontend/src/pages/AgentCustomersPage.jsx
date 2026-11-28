import { useState, useEffect, useMemo, useCallback } from 'react'
import {
  getAgentCustomers,
  updateAgentCustomer,
  getCustomerTransactionReport,
} from '../services/agentService'
import { useToast } from '../context/ToastContext'
import './AgentCustomersPage.css'

// Icons
import navHomeIcon from '../assets/agent/nav-home.svg'
import navTransactIcon from '../assets/agent/nav-transact.svg'
import navCustomersIcon from '../assets/agent/nav-customers.svg'
import navOnboardIcon from '../assets/agent/nav-onboard.svg'
import navLedgerIcon from '../assets/agent/nav-ledger.svg'
import txMerchantStoreIcon from '../assets/agent/tx-merchant-store.svg'
import txShareWhatsappIcon from '../assets/agent/tx-share-whatsapp.svg'
import succPrinterIcon from '../assets/agent/succ-printer.svg'

const money = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

export default function AgentCustomersPage({
  agent,
  onNavigateHome,
  onNavigateTransact,
  onNavigateOnboard,
  onNavigateLedger,
}) {
  const { toast } = useToast()

  // State
  const [customers, setCustomers] = useState([])
  const [availableSchemes, setAvailableSchemes] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')

  // Edit Modal State
  const [editingCustomer, setEditingCustomer] = useState(null)
  const [editName, setEditName] = useState('')
  const [editShopName, setEditShopName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [editAddress, setEditAddress] = useState('')
  const [editEnrolledSchemeIds, setEditEnrolledSchemeIds] = useState([])
  const [editSchemeTargets, setEditSchemeTargets] = useState({})
  const [isSavingEdit, setIsSavingEdit] = useState(false)

  // Report Modal State
  const [reportingCustomer, setReportingCustomer] = useState(null)
  const [reportRange, setReportRange] = useState('today') // today, week, month, year, custom
  const [reportStartDate, setReportStartDate] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })
  const [reportEndDate, setReportEndDate] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })
  const [reportData, setReportData] = useState(null)
  const [isLoadingReport, setIsLoadingReport] = useState(false)

  // Fetch Customers Directory
  const fetchCustomers = useCallback(() => {
    return getAgentCustomers()
      .then((res) => {
        setCustomers(res.customers || [])
        setAvailableSchemes(res.availableSchemes || [])
      })
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : 'Unable to load customer directory.',
          'Connection Error',
        )
      })
  }, [toast])

  useEffect(() => {
    let isMounted = true
    fetchCustomers().finally(() => {
      if (isMounted) setIsLoading(false)
    })
    return () => {
      isMounted = false
    }
  }, [fetchCustomers])

  // Filtered customer list
  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return customers
    return customers.filter((c) => {
      const name = (c.name || '').toLowerCase()
      const shop = (c.shopName || '').toLowerCase()
      const phone = (c.phone || '').toLowerCase()
      const acct = (c.accountNo || '').toLowerCase()
      return name.includes(q) || shop.includes(q) || phone.includes(q) || acct.includes(q)
    })
  }, [customers, searchQuery])

  // Open Edit Modal
  const handleOpenEdit = (customer) => {
    setEditingCustomer(customer)
    setEditName(customer.name || '')
    setEditShopName(customer.shopName || '')
    setEditPhone(customer.phone || '')
    setEditEmail(customer.email || '')
    setEditAddress(customer.address || '')
    const enrolledIds = customer.enrolledSchemes?.map((s) => s.schemeId || s._id) || []
    setEditEnrolledSchemeIds(enrolledIds.length > 0 ? enrolledIds : (customer.schemeId ? [customer.schemeId] : []))
    const targets = {}
    if (customer.enrolledSchemes) {
      customer.enrolledSchemes.forEach((s) => {
        targets[s.schemeId || s._id] = s.monthlyTarget != null ? s.monthlyTarget : 15000
      })
    }
    setEditSchemeTargets(targets)
  }

  const handleEditSchemeTargetChange = (schemeId, val) => {
    setEditSchemeTargets((prev) => ({
      ...prev,
      [schemeId]: val,
    }))
  }

  // Toggle scheme in edit modal
  const handleToggleEditScheme = (schemeId) => {
    setEditEnrolledSchemeIds((prev) => {
      if (prev.includes(schemeId)) {
        if (prev.length === 1) {
          toast.info('Customer must remain enrolled in at least one scheme.', 'Scheme Required')
          return prev
        }
        return prev.filter((id) => id !== schemeId)
      }
      return [...prev, schemeId]
    })
  }

  // Save Edit Customer
  const handleSaveEdit = async (e) => {
    if (e) e.preventDefault()
    if (!editName.trim() || !editPhone.trim()) {
      toast.error('Customer name and contact number are required.', 'Validation Error')
      return
    }
    if (editEnrolledSchemeIds.length === 0) {
      toast.error('Please select at least one scheme for the customer.', 'Validation Error')
      return
    }

    setIsSavingEdit(true)
    try {
      await updateAgentCustomer(editingCustomer._id, {
        name: editName.trim(),
        shopName: editShopName.trim(),
        phone: editPhone.trim(),
        email: editEmail.trim(),
        address: editAddress.trim(),
        enrolledSchemeIds: editEnrolledSchemeIds,
        schemeTargets: editSchemeTargets,
      })

      toast.success(
        `Customer profile for "${editName}" updated. Recorded in bank audit register.`,
        'Profile Updated',
        3000,
      )

      setEditingCustomer(null)
      fetchCustomers()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to update customer details.',
        'Update Error',
      )
    } finally {
      setIsSavingEdit(false)
    }
  }

  // Open Statement / Report Modal
  const handleOpenReport = useCallback((customer, range = 'today') => {
    setReportingCustomer(customer)
    setReportRange(range)
    setIsLoadingReport(true)

    getCustomerTransactionReport(customer._id, {
      range,
      startDate: reportStartDate,
      endDate: reportEndDate,
    })
      .then((data) => {
        setReportData(data)
      })
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : 'Unable to generate statement report.',
          'Report Error',
        )
      })
      .finally(() => {
        setIsLoadingReport(false)
      })
  }, [reportStartDate, reportEndDate, toast])

  // Change Date Range Filter in Report Modal
  const handleChangeReportRange = (range) => {
    setReportRange(range)
    if (!reportingCustomer) return

    setIsLoadingReport(true)
    getCustomerTransactionReport(reportingCustomer._id, {
      range,
      startDate: reportStartDate,
      endDate: reportEndDate,
    })
      .then((data) => {
        setReportData(data)
      })
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : 'Unable to filter statement.',
          'Report Error',
        )
      })
      .finally(() => {
        setIsLoadingReport(false)
      })
  }

  // Custom date submit
  const handleApplyCustomDate = () => {
    if (!reportingCustomer) return
    setIsLoadingReport(true)
    getCustomerTransactionReport(reportingCustomer._id, {
      range: 'custom',
      startDate: reportStartDate,
      endDate: reportEndDate,
    })
      .then((data) => {
        setReportData(data)
      })
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : 'Unable to apply custom dates.',
          'Report Error',
        )
      })
      .finally(() => {
        setIsLoadingReport(false)
      })
  }

  // Print Thermal Report (ESC/POS 58mm)
  const handlePrintThermal = () => {
    window.print()
  }

  // Share via WhatsApp
  const handleShareWhatsApp = () => {
    if (!reportData) return
    const c = reportData.customer || {}
    const s = reportData.summary || {}
    const p = reportData.period || {}

    const pad = (val) => Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

    const lines = [
      `*CUSTOMER PASSBOOK STATEMENT*`,
      `*Bank:* ${reportData.bank?.name || 'Bank of Maharashtra'}`,
      `*Customer:* ${c.name} ${c.shopName ? `(${c.shopName})` : ''}`,
      `*Account:* ${c.accountNo || ''}`,
      `*Period:* ${p.label || 'Today'}`,
      `--------------------------------`,
      `*Opening Balance:* ₹${pad(reportData.openingBalance)}`,
      `*Total Receipts (CR):* ₹${pad(s.receipts?.total)}`,
      `  • Cash Receipts: ₹${pad(s.receipts?.cash)} (${s.receipts?.cashCount || 0} tx)`,
      `  • Transfer Receipts: ₹${pad(s.receipts?.transfer)} (${s.receipts?.transferCount || 0} tx)`,
      `*Total Payments (DR):* ₹${pad(s.payments?.total)}`,
      `  • Cash Payments: ₹${pad(s.payments?.cash)} (${s.payments?.cashCount || 0} tx)`,
      `  • Transfer Payments: ₹${pad(s.payments?.transfer)} (${s.payments?.transferCount || 0} tx)`,
      `*Net Cash Flow:* ₹${pad(s.netDifference)}`,
      `*Closing Balance:* ₹${pad(s.closingBalance)}`,
      `--------------------------------`,
      `*Transactions List (${reportData.transactions?.length || 0}):*`,
    ]

    const txs = reportData.transactions || []
    txs.slice(0, 15).forEach((tx, idx) => {
      lines.push(`${idx + 1}. ${tx.date} ${tx.time} | #${tx.receiptNo} | ${tx.type} (${tx.mode}): ₹${tx.amount} | Bal: ₹${tx.runningBalance}`)
    })

    if (txs.length > 15) {
      lines.push(`... and ${txs.length - 15} more records`)
    }

    lines.push(`--------------------------------`)
    lines.push(`Field Agent: ${reportData.agent?.name || agent?.name || 'Authorized Agent'} (${reportData.agent?.userID || 'AGT-1021'})`)
    lines.push(`Generated: ${new Date().toLocaleString('en-IN')}`)
    lines.push(`Thank you for banking with us!`)

    const text = lines.join('\n')
    let cleanPhone = (c.phone || '').replace(/[^0-9]/g, '')
    if (cleanPhone.length === 10) cleanPhone = `91${cleanPhone}`

    const url = cleanPhone
      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(text)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`

    window.open(url, '_blank')
  }

  return (
    <div className="agent-customers-shell">
      <div className="agent-customers-container">
        {/* Top Header */}
        <header className="agent-customers-header">
          <div className="agent-customers-header-row">
            <div className="agent-customers-title-wrap">
              <button
                type="button"
                className="agent-customers-back-btn"
                onClick={onNavigateHome}
                title="Return to Home"
                aria-label="Back to Home"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
              <div>
                <h1 className="agent-customers-header-title">Customer Directory</h1>
                <p className="agent-customers-header-sub">Manage merchant profiles &amp; passbook statements</p>
              </div>
            </div>

            <button
              type="button"
              className="agent-customers-add-btn"
              onClick={onNavigateOnboard}
              title="Onboard New Customer"
            >
              <span>+ Enroll</span>
            </button>
          </div>

          {/* Search Box */}
          <div className="agent-customers-search-bar">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              placeholder="Search by customer name, shop, or phone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search Customers"
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear-btn"
                onClick={() => setSearchQuery('')}
                title="Clear search"
              >
                ✕
              </button>
            )}
          </div>
        </header>

        {/* Directory Content */}
        <main className="agent-customers-main">
          <div className="agent-customers-summary-bar">
            <span className="summary-count">
              Showing <strong>{filteredCustomers.length}</strong> of {customers.length} merchants
            </span>
            <span className="summary-badge">Route Managed</span>
          </div>

          {isLoading ? (
            <div className="agent-customers-loading">
              <div className="agent-customers-spinner" />
              <span>Loading customer portfolio...</span>
            </div>
          ) : filteredCustomers.length === 0 ? (
            <div className="agent-customers-empty">
              <div className="empty-icon-wrap">
                <img src={txMerchantStoreIcon} alt="" width="32" height="32" />
              </div>
              <h3>No matching customers found</h3>
              <p>
                {searchQuery
                  ? `No results matching "${searchQuery}". Try a different keyword.`
                  : 'You have not onboarded any customers yet.'}
              </p>
              {searchQuery && (
                <button
                  type="button"
                  className="empty-action-btn"
                  onClick={() => setSearchQuery('')}
                >
                  Clear Filter
                </button>
              )}
            </div>
          ) : (
            <div className="agent-customers-list">
              {filteredCustomers.map((cust) => {
                const initial = (cust.name || 'C').charAt(0).toUpperCase()
                const enrolled = cust.enrolledSchemes || []

                return (
                  <article key={cust._id} className="agent-customer-card">
                    <div className="customer-card-top">
                      <div className="customer-avatar">{initial}</div>
                      <div className="customer-info-box">
                        <div className="customer-name-row">
                          <h2 className="customer-name">{cust.name}</h2>
                          <span className="customer-acct-pill">{cust.accountNo}</span>
                        </div>
                        {cust.shopName && (
                          <div className="customer-shop-name">{cust.shopName}</div>
                        )}
                        <div className="customer-meta-row">
                          <span className="customer-phone">📞 {cust.phone}</span>
                          {cust.address && (
                            <span className="customer-address">📍 {cust.address}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Enrolled Schemes & Balances */}
                    <div className="customer-schemes-section">
                      <span className="schemes-label">Enrolled Scheme(s):</span>
                      <div className="schemes-chips-wrap">
                        {enrolled.length > 0 ? (
                          enrolled.map((s) => (
                            <div key={s._id || s.schemeId} className="scheme-tag-chip">
                              <span className="scheme-tag-name">{s.name || s.schemeName}</span>
                              <span className="scheme-tag-bal">{money(s.balance)}</span>
                              {s.monthlyTarget != null && (
                                <span className="scheme-tag-target" title="Individual Monthly Target">
                                  🎯 {money(s.monthlyTarget)}/mo
                                </span>
                              )}
                            </div>
                          ))
                        ) : (
                          <div className="scheme-tag-chip">
                            <span className="scheme-tag-name">Daily Pigmy</span>
                            <span className="scheme-tag-bal">{money(cust.balance)}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Stats & Total Balance Row */}
                    <div className="customer-card-stats-row">
                      <div className="stats-col">
                        <span className="stats-label">Total Balance</span>
                        <span className="stats-value text-emerald">
                          {money(cust.totalBalance ?? cust.balance)}
                        </span>
                      </div>
                      <div className="stats-col">
                        <span className="stats-label">Total Deposits</span>
                        <span className="stats-value text-slate">
                          {money(cust.stats?.totalDeposits || 0)}
                        </span>
                      </div>
                      <div className="stats-col">
                        <span className="stats-label">Collections</span>
                        <span className="stats-value text-slate">
                          {cust.stats?.txCount || 0} visits
                        </span>
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="customer-card-actions">
                      <button
                        type="button"
                        className="customer-btn btn-statement"
                        onClick={() => handleOpenReport(cust, 'today')}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                          <polyline points="14 2 14 8 20 8" />
                          <line x1="16" y1="13" x2="8" y2="13" />
                          <line x1="16" y1="17" x2="8" y2="17" />
                          <polyline points="10 9 9 9 8 9" />
                        </svg>
                        <span>Statement / Report</span>
                      </button>

                      <button
                        type="button"
                        className="customer-btn btn-edit"
                        onClick={() => handleOpenEdit(cust)}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                        </svg>
                        <span>Edit Details</span>
                      </button>

                      <button
                        type="button"
                        className="customer-btn btn-transact"
                        onClick={() => {
                          if (onNavigateTransact) onNavigateTransact(cust._id)
                        }}
                      >
                        <span>Transact →</span>
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </main>

        {/* ===================================================================
            EDIT CUSTOMER MODAL
            =================================================================== */}
        {editingCustomer && (
          <div className="agent-cust-modal-backdrop" onClick={() => setEditingCustomer(null)}>
            <div
              className="agent-cust-modal-card"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label="Edit Customer Details"
            >
              <div className="modal-header">
                <div>
                  <h3 className="modal-title">Edit Customer Profile</h3>
                  <span className="modal-subtitle">ID: {editingCustomer.accountNo} • Changes are audited</span>
                </div>
                <button
                  type="button"
                  className="modal-close-btn"
                  onClick={() => setEditingCustomer(null)}
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleSaveEdit} className="modal-form">
                <div className="form-group">
                  <label htmlFor="edit-name">Full Customer / Contact Name *</label>
                  <input
                    id="edit-name"
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="edit-shop">Shop / Enterprise Name *</label>
                  <input
                    id="edit-shop"
                    type="text"
                    value={editShopName}
                    onChange={(e) => setEditShopName(e.target.value)}
                    required
                  />
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="edit-phone">Contact Phone *</label>
                    <input
                      id="edit-phone"
                      type="text"
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="edit-email">Email Address</label>
                    <input
                      id="edit-email"
                      type="email"
                      value={editEmail}
                      onChange={(e) => setEditEmail(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="edit-address">Store Address / Location</label>
                  <input
                    id="edit-address"
                    type="text"
                    value={editAddress}
                    onChange={(e) => setEditAddress(e.target.value)}
                  />
                </div>

                {/* Scheme Enrollment Selection */}
                <div className="form-group">
                  <label>
                    Enrolled Schemes * <span className="text-orange">(Only enrolled schemes can be transacted)</span>
                  </label>
                  <div className="modal-schemes-picker">
                    {availableSchemes.map((s) => {
                      const isEnrolled = editEnrolledSchemeIds.includes(s._id)
                      return (
                        <div
                          key={s._id}
                          className={`modal-scheme-option ${isEnrolled ? 'is-selected' : ''}`}
                          onClick={() => handleToggleEditScheme(s._id)}
                        >
                          <div className="modal-scheme-top-line">
                            <div className="modal-scheme-checkbox">
                              {isEnrolled ? '✓' : ''}
                            </div>
                            <div className="modal-scheme-meta">
                              <span className="modal-scheme-name">{s.name}</span>
                              <span className="modal-scheme-op">
                                {s.permittedOperation === 'S' ? 'Deposit Only' : 'Deposit & Withdraw'}
                              </span>
                            </div>
                          </div>

                          {/* Individual Monthly Target Input */}
                          {isEnrolled && (
                            <div
                              className="modal-scheme-target-box"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <label htmlFor={`edit-target-${s._id}`}>Monthly Target:</label>
                              <div className="modal-target-input-wrap">
                                <span>₹</span>
                                <input
                                  id={`edit-target-${s._id}`}
                                  type="number"
                                  min="500"
                                  step="500"
                                  value={editSchemeTargets[s._id] !== undefined ? editSchemeTargets[s._id] : 15000}
                                  onChange={(e) => handleEditSchemeTargetChange(s._id, e.target.value)}
                                  placeholder="15000"
                                />
                                <span className="modal-target-suffix">/mo</span>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>

                <div className="modal-actions-row">
                  <button
                    type="button"
                    className="modal-cancel-btn"
                    onClick={() => setEditingCustomer(null)}
                    disabled={isSavingEdit}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="modal-save-btn"
                    disabled={isSavingEdit}
                  >
                    {isSavingEdit ? 'Saving & Auditing...' : 'Save Changes'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* ===================================================================
            TRANSACTION REPORT / STATEMENT MODAL
            =================================================================== */}
        {reportingCustomer && (
          <div className="agent-cust-modal-backdrop" onClick={() => setReportingCustomer(null)}>
            <div
              className="agent-report-modal-card"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label="Customer Transaction Statement"
            >
              {/* Report Modal Header */}
              <div className="report-modal-header">
                <div>
                  <h3 className="modal-title">Transaction Statement</h3>
                  <span className="modal-subtitle">
                    {reportingCustomer.name} ({reportingCustomer.shopName || 'Merchant'}) • {reportingCustomer.accountNo}
                  </span>
                </div>
                <button
                  type="button"
                  className="modal-close-btn"
                  onClick={() => setReportingCustomer(null)}
                >
                  ✕
                </button>
              </div>

              {/* Date Filter Range Tabs: Today (default), This Week, This Month, This Year, Custom Date */}
              <div className="report-filter-tabs">
                {[
                  { id: 'today', label: 'Today' },
                  { id: 'week', label: 'This Week' },
                  { id: 'month', label: 'This Month' },
                  { id: 'year', label: 'This Year' },
                  { id: 'custom', label: 'Custom Date' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    className={`report-tab-pill ${reportRange === tab.id ? 'is-active' : ''}`}
                    onClick={() => handleChangeReportRange(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Custom Date Inputs if custom is selected */}
              {reportRange === 'custom' && (
                <div className="report-custom-date-box">
                  <div className="date-input-group">
                    <label htmlFor="report-from">From:</label>
                    <input
                      id="report-from"
                      type="date"
                      value={reportStartDate}
                      onChange={(e) => setReportStartDate(e.target.value)}
                    />
                  </div>
                  <div className="date-input-group">
                    <label htmlFor="report-to">To:</label>
                    <input
                      id="report-to"
                      type="date"
                      value={reportEndDate}
                      onChange={(e) => setReportEndDate(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="custom-date-apply-btn"
                    onClick={handleApplyCustomDate}
                  >
                    Apply
                  </button>
                </div>
              )}

              {/* Report Body */}
              <div className="report-modal-body">
                {isLoadingReport ? (
                  <div className="report-loading">
                    <div className="agent-customers-spinner" />
                    <span>Compiling ledger statement...</span>
                  </div>
                ) : !reportData ? (
                  <div className="report-loading">
                    <span>Unable to load report data.</span>
                  </div>
                ) : (
                  <>
                    {/* Screen View of the Statement */}
                    <div className="statement-screen-view">
                      <div className="statement-header-card">
                        <div className="stmt-bank-name">{reportData.bank?.name || 'Bank of Maharashtra'}</div>
                        <div className="stmt-period-label">{reportData.period?.label}</div>
                        <div className="stmt-agent-info">
                          Field Agent: {reportData.agent?.name || agent?.name || 'Agent'} ({reportData.agent?.userID || 'AGT-1021'})
                        </div>
                      </div>

                      {/* Opening Balance Card */}
                      <div className="stmt-opening-bar">
                        <span>Opening Balance (Start of Period)</span>
                        <strong>{money(reportData.openingBalance)}</strong>
                      </div>

                      {/* Transactions Stream */}
                      <div className="stmt-transactions-box">
                        <div className="stmt-table-header">
                          <span>Date &amp; Receipt</span>
                          <span>Scheme / Type</span>
                          <span style={{ textAlign: 'right' }}>Amount</span>
                          <span style={{ textAlign: 'right' }}>Balance</span>
                        </div>

                        {reportData.transactions?.length === 0 ? (
                          <div className="stmt-no-tx">
                            No transactions recorded for {reportData.period?.label}.
                          </div>
                        ) : (
                          <div className="stmt-tx-list">
                            {reportData.transactions?.map((tx) => (
                              <div key={tx._id} className="stmt-tx-row">
                                <div className="stmt-col-meta">
                                  <span className="stmt-tx-time">{tx.date} {tx.time}</span>
                                  <span className="stmt-tx-receipt">#{tx.receiptNo}</span>
                                </div>
                                <div className="stmt-col-scheme">
                                  <span className="stmt-tx-scheme">{tx.scheme}</span>
                                  <span className={`stmt-tx-badge ${tx.type === 'CR' ? 'is-cr' : 'is-dr'}`}>
                                    {tx.type} • {tx.mode}
                                  </span>
                                </div>
                                <div className={`stmt-col-amt ${tx.type === 'CR' ? 'text-emerald' : 'text-rust'}`}>
                                  {tx.type === 'CR' ? '+' : '-'}{money(tx.amount)}
                                </div>
                                <div className="stmt-col-bal">
                                  {money(tx.runningBalance)}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Statement End Summary Report */}
                      <div className="stmt-summary-card">
                        <div className="summary-title">Statement Financial Summary</div>
                        <div className="summary-grid">
                          <div className="summary-item">
                            <span className="summary-item-label">Cash Receipts</span>
                            <span className="summary-item-val text-emerald">
                              {money(reportData.summary?.receipts?.cash)}
                            </span>
                          </div>
                          <div className="summary-item">
                            <span className="summary-item-label">Transfer Receipts</span>
                            <span className="summary-item-val text-emerald">
                              {money(reportData.summary?.receipts?.transfer)}
                            </span>
                          </div>
                          <div className="summary-item summary-item-subtotal">
                            <span className="summary-item-label">Total Receipts (CR)</span>
                            <span className="summary-item-val text-emerald">
                              {money(reportData.summary?.receipts?.total)}
                            </span>
                          </div>

                          <div className="summary-item">
                            <span className="summary-item-label">Cash Payments</span>
                            <span className="summary-item-val text-rust">
                              {money(reportData.summary?.payments?.cash)}
                            </span>
                          </div>
                          <div className="summary-item">
                            <span className="summary-item-label">Transfer Payments</span>
                            <span className="summary-item-val text-rust">
                              {money(reportData.summary?.payments?.transfer)}
                            </span>
                          </div>
                          <div className="summary-item summary-item-subtotal">
                            <span className="summary-item-label">Total Payments (DR)</span>
                            <span className="summary-item-val text-rust">
                              {money(reportData.summary?.payments?.total)}
                            </span>
                          </div>

                          <div className="summary-item summary-item-highlight">
                            <span className="summary-item-label">Net Movement</span>
                            <span className={`summary-item-val ${(reportData.summary?.netDifference || 0) >= 0 ? 'text-emerald' : 'text-rust'}`}>
                              {money(reportData.summary?.netDifference)}
                            </span>
                          </div>
                          <div className="summary-item summary-item-highlight is-closing">
                            <span className="summary-item-label">Closing Passbook Balance</span>
                            <span className="summary-item-val text-emerald">
                              {money(reportData.summary?.closingBalance)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* =========================================================
                        PRINTABLE ESC/POS 58mm CONTINUOUS ROLL AREA (Hidden on screen)
                        ========================================================= */}
                    <div className="print-area">
                      <div className="thermal-print-slip">
                        <div className="tp-center tp-bank">{reportData.bank?.name || 'BANK OF MAHARASHTRA'}</div>
                        <div className="tp-center tp-branch">DOORSTEP COLLECTION SERVICE</div>
                        <div className="tp-divider">================================</div>
                        <div className="tp-center tp-title">CUSTOMER STATEMENT OF ACCOUNT</div>
                        <div className="tp-divider">--------------------------------</div>
                        <div className="tp-row"><span>CUSTOMER:</span><strong>{reportData.customer?.name}</strong></div>
                        {reportData.customer?.shopName && (
                          <div className="tp-row"><span>SHOP:</span><span>{reportData.customer?.shopName}</span></div>
                        )}
                        <div className="tp-row"><span>ACCOUNT:</span><span>{reportData.customer?.accountNo}</span></div>
                        <div className="tp-row"><span>PHONE:</span><span>{reportData.customer?.phone}</span></div>
                        <div className="tp-row"><span>AGENT:</span><span>{reportData.agent?.name} ({reportData.agent?.userID})</span></div>
                        <div className="tp-row"><span>PERIOD:</span><strong>{reportData.period?.label}</strong></div>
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
                              <span>{tx.type} ({tx.mode[0]})</span>
                              <span>₹{tx.amount}</span>
                              <span>₹{tx.runningBalance}</span>
                            </div>
                            <div className="tp-tx-sub">#{tx.receiptNo} • {tx.scheme}</div>
                          </div>
                        ))}

                        <div className="tp-divider">================================</div>
                        <div className="tp-center tp-bold">FINANCIAL TOTALS</div>
                        <div className="tp-divider">--------------------------------</div>
                        <div className="tp-row"><span>Cash Receipts:</span><span>{money(reportData.summary?.receipts?.cash)}</span></div>
                        <div className="tp-row"><span>Transfer Receipts:</span><span>{money(reportData.summary?.receipts?.transfer)}</span></div>
                        <div className="tp-row tp-bold"><span>TOTAL RECEIPTS (CR):</span><span>{money(reportData.summary?.receipts?.total)}</span></div>
                        <div className="tp-divider">--------------------------------</div>
                        <div className="tp-row"><span>Cash Payments:</span><span>{money(reportData.summary?.payments?.cash)}</span></div>
                        <div className="tp-row"><span>Transfer Payments:</span><span>{money(reportData.summary?.payments?.transfer)}</span></div>
                        <div className="tp-row tp-bold"><span>TOTAL PAYMENTS (DR):</span><span>{money(reportData.summary?.payments?.total)}</span></div>
                        <div className="tp-divider">--------------------------------</div>
                        <div className="tp-row"><span>Net Flow:</span><span>{money(reportData.summary?.netDifference)}</span></div>
                        <div className="tp-row tp-bold tp-closing">
                          <span>CLOSING BAL:</span>
                          <span>{money(reportData.summary?.closingBalance)}</span>
                        </div>
                        <div className="tp-divider">================================</div>
                        <div className="tp-center">Generated: {new Date().toLocaleString('en-IN')}</div>
                        <div className="tp-center">*** CUSTOMER COPY ***</div>
                        <div className="tp-cut-space" />
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Report Modal Footer: Thermal Print & WhatsApp Share */}
              <div className="report-modal-footer">
                <button
                  type="button"
                  className="report-btn btn-print"
                  onClick={handlePrintThermal}
                  disabled={isLoadingReport || !reportData}
                >
                  <img src={succPrinterIcon} alt="" width="18" height="18" />
                  <span>Print Slip (58mm)</span>
                </button>

                <button
                  type="button"
                  className="report-btn btn-whatsapp"
                  onClick={handleShareWhatsApp}
                  disabled={isLoadingReport || !reportData}
                >
                  <img src={txShareWhatsappIcon} alt="" width="18" height="18" />
                  <span>Share WhatsApp</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Fixed Bottom Navigation */}
        <nav className="agent-customers-nav" aria-label="Agent Navigation">
          <button
            type="button"
            className="agent-customers-nav-btn"
            onClick={onNavigateHome}
          >
            <img src={navHomeIcon} alt="" width="16.5" height="16.5" />
            <span>Home</span>
          </button>

          <button
            type="button"
            className="agent-customers-nav-btn"
            onClick={onNavigateTransact}
          >
            <img src={navTransactIcon} alt="" width="20" height="14.5" />
            <span>Transact</span>
          </button>

          <button
            type="button"
            className="agent-customers-nav-btn is-active"
            aria-current="page"
          >
            <img src={navCustomersIcon} alt="" width="18" height="18" />
            <span>Customers</span>
          </button>

          <button
            type="button"
            className="agent-customers-nav-btn"
            onClick={onNavigateOnboard}
          >
            <img src={navOnboardIcon} alt="" width="20" height="14.5" />
            <span>Onboard</span>
          </button>

          <button
            type="button"
            className="agent-customers-nav-btn"
            onClick={onNavigateLedger}
          >
            <img src={navLedgerIcon} alt="" width="16.5" height="18.5" />
            <span>Ledger</span>
          </button>
        </nav>
      </div>
    </div>
  )
}
