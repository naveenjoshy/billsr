import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TRANSACTION_CHANGE_EVENTS, useSocketEvent } from '../hooks/useSocketEvent'
import {
  getAgentCustomers,
  updateAgentCustomer,
  getCustomerTransactionReport,
} from '../services/agentService'
import { useToast } from '../context/ToastContext'
import PhoneInput from '../components/PhoneInput'
import EmailOtpVerify from '../components/EmailOtpVerify'
import ImageEditField from '../components/ImageEditField'
import LocationEditField from '../components/LocationEditField'
import { normalizePhoneDigits, toStoredPhone, validatePhone } from '../utils/validators'
import { ALLOWED_IMAGE_TYPES, uploadPhoto, validateImageFile } from '../services/uploadService'
import { CUSTOMER_CATEGORIES, DEFAULT_CUSTOMER_CATEGORY } from '../constants/customerCategories'
import { ACCOUNT_NO_PATTERN } from '../constants/accountNo'
import './AgentCustomersPage.css'
import '../styles/thermal-print.css'

// Navigation & Header Components
import AgentBottomNav from '../components/AgentBottomNav'
import AgentHeader from '../components/AgentHeader'
import CustomerCardModal from '../components/CustomerCardModal'
import CustomerQrPassCard from '../components/CustomerQrPassCard'
import ThermalCustomerStatementSlip from '../components/ThermalCustomerStatementSlip'
import { buildAgentCustomerStatementMessage } from '../components/messages/AgentCustomerStatementMessageTemplate'
import txMerchantStoreIcon from '../assets/agent/tx-merchant-store.svg'
import txShareWhatsappIcon from '../assets/agent/tx-share-whatsapp.svg'
import succPrinterIcon from '../assets/agent/succ-printer.svg'
import { money } from '../utils/money'
import { istDayKey } from '../utils/dateFormat'
import { Loader } from '../components/Loader'

export default function AgentCustomersPage({
  user,
  agent,
  onNavigateHome,
  onNavigateTransact,
  onNavigateOnboard,
  onNavigateRoutes,
  onNavigateLedger,
}) {
  const { toast } = useToast()

  // State
  const [customers, setCustomers] = useState([])
  const [availableSchemes, setAvailableSchemes] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

  // Edit Modal State
  const [editingCustomer, setEditingCustomer] = useState(null)
  const [editAccountNo, setEditAccountNo] = useState('')
  const [editCategory, setEditCategory] = useState(DEFAULT_CUSTOMER_CATEGORY)
  const [editName, setEditName] = useState('')
  const [editShopName, setEditShopName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [editEmailVerificationToken, setEditEmailVerificationToken] = useState('')
  const [editAddress, setEditAddress] = useState('')
  const [editLatitude, setEditLatitude] = useState(null)
  const [editLongitude, setEditLongitude] = useState(null)
  const [editEnrolledSchemeIds, setEditEnrolledSchemeIds] = useState([])
  const [editSchemeTargets, setEditSchemeTargets] = useState({})
  const [isSavingEdit, setIsSavingEdit] = useState(false)
  // Newly uploaded photo keys; null means "keep the existing photo".
  const [editCustomerPhotoKey, setEditCustomerPhotoKey] = useState(null)
  const [editShopPhotoKey, setEditShopPhotoKey] = useState(null)
  const [editCustomerPhotoPreview, setEditCustomerPhotoPreview] = useState('')
  const [editShopPhotoPreview, setEditShopPhotoPreview] = useState('')
  const [uploadingEditPhoto, setUploadingEditPhoto] = useState('')

  useEffect(() => () => {
    if (editCustomerPhotoPreview) URL.revokeObjectURL(editCustomerPhotoPreview)
  }, [editCustomerPhotoPreview])

  useEffect(() => () => {
    if (editShopPhotoPreview) URL.revokeObjectURL(editShopPhotoPreview)
  }, [editShopPhotoPreview])

  // Report Modal State
  const [reportingCustomer, setReportingCustomer] = useState(null)
  const [detailCustomer, setDetailCustomer] = useState(null)
  const [qrCustomer, setQrCustomer] = useState(null)
  const [reportRange, setReportRange] = useState('today') // today, week, month, year, custom
  const [reportStartDate, setReportStartDate] = useState(istDayKey)
  const [reportEndDate, setReportEndDate] = useState(istDayKey)
  const [reportData, setReportData] = useState(null)
  const [isLoadingReport, setIsLoadingReport] = useState(false)

  // Fetch Customers Directory
  const fetchCustomers = useCallback(() => {
    return getAgentCustomers()
      .then((res) => {
        setLoadFailed(false)
        setCustomers(res.customers || [])
        setAvailableSchemes(res.availableSchemes || [])
      })
      .catch((err) => {
        setLoadFailed(true)
        toast.error(
          err instanceof Error ? err.message : 'Unable to load customer...',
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

  // Filtered customer list, sorted alphabetically
  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const list = !q
      ? customers
      : customers.filter((c) => {
        const name = (c.name || '').toLowerCase()
        const shop = (c.shopName || '').toLowerCase()
        const phone = (c.phone || '').toLowerCase()
        const acct = (c.accountNo || '').toLowerCase()
        return name.includes(q) || shop.includes(q) || phone.includes(q) || acct.includes(q)
      })
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))
  }, [customers, searchQuery])

  // Counts the edit windows opened, so an upload that finishes late cannot fill the next person's form.
  const editWindow = useRef(0)

  const handleEditPhotoChange = (field, purpose) => async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const fileErr = validateImageFile(file)
    if (fileErr) {
      toast.error(fileErr, 'Validation Error')
      return
    }
    const openedIn = editWindow.current
    setUploadingEditPhoto(field)
    try {
      const key = await uploadPhoto(purpose, file)
      if (openedIn !== editWindow.current) return
      const preview = URL.createObjectURL(file)
      if (field === 'customer') {
        setEditCustomerPhotoKey(key)
        setEditCustomerPhotoPreview(preview)
      } else {
        setEditShopPhotoKey(key)
        setEditShopPhotoPreview(preview)
      }
    } catch (err) {
      if (openedIn === editWindow.current) toast.error(err instanceof Error ? err.message : 'Photo upload failed.', 'Upload Error')
    } finally {
      if (openedIn === editWindow.current) setUploadingEditPhoto('')
    }
  }

  // Open Edit Modal
  const handleOpenEdit = (customer) => {
    editWindow.current += 1
    setUploadingEditPhoto('')
    setEditingCustomer(customer)
    setEditCustomerPhotoKey(null)
    setEditShopPhotoKey(null)
    setEditCustomerPhotoPreview('')
    setEditShopPhotoPreview('')
    setEditAccountNo(customer.accountNo || '')
    setEditCategory(customer.category || customer.type || DEFAULT_CUSTOMER_CATEGORY)
    setEditName(customer.name || '')
    setEditShopName(customer.shopName || '')
    setEditPhone(normalizePhoneDigits(customer.phone || ''))
    setEditEmail(customer.email || '')
    setEditEmailVerificationToken('')
    setEditAddress(customer.address || '')
    setEditLatitude(Number.isFinite(customer.location?.lat) ? customer.location.lat : null)
    setEditLongitude(Number.isFinite(customer.location?.lng) ? customer.location.lng : null)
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
    if (!ACCOUNT_NO_PATTERN.test(editAccountNo.trim())) {
      toast.error('Account Number is required (1–20 letters, digits, or hyphens).', 'Validation Error')
      return
    }
    if (!editName.trim()) {
      toast.error('Customer name is required.', 'Validation Error')
      return
    }
    const phoneErr = validatePhone(editPhone, 'Contact Phone')
    if (phoneErr) {
      toast.error(phoneErr, 'Validation Error')
      return
    }
    if (editEnrolledSchemeIds.length === 0) {
      toast.error('Please select at least one scheme for the customer.', 'Validation Error')
      return
    }
    if (uploadingEditPhoto) {
      toast.error('Please wait for the photo upload to finish.', 'Validation Error')
      return
    }

    const originalEmail = (editingCustomer.email || '').trim().toLowerCase()
    const nextEmail = editEmail.trim().toLowerCase()
    const emailChanged = nextEmail !== originalEmail
    if (emailChanged && nextEmail && !editEmailVerificationToken) {
      toast.error('Please verify the new email address with OTP before saving.', 'Email Verification Required')
      return
    }

    setIsSavingEdit(true)
    try {
      const res = await updateAgentCustomer(editingCustomer._id, {
        accountNo: editAccountNo.trim(),
        category: editCategory,
        name: editName.trim(),
        shopName: editShopName.trim(),
        phone: toStoredPhone(editPhone),
        email: editEmail.trim(),
        ...(emailChanged && nextEmail && { emailVerificationToken: editEmailVerificationToken }),
        address: editAddress.trim(),
        enrolledSchemeIds: editEnrolledSchemeIds,
        schemeTargets: editSchemeTargets,
        ...(editCustomerPhotoKey && { customerPhotoUrl: editCustomerPhotoKey }),
        ...(editShopPhotoKey && { shopPhotoUrl: editShopPhotoKey }),
        ...(Number.isFinite(editLatitude) && Number.isFinite(editLongitude) && {
          latitude: editLatitude,
          longitude: editLongitude,
        }),
      })

      // Agent edits are only queued, so say so: the list keeps the old details until the bank approves.
      toast.success(res.message, 'Sent for Bank Approval')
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
  // Only the answer to the newest request is shown, so one customer's statement never lands in another's window.
  const reportRequest = useRef(0)

  const loadReport = useCallback((customerId, range) => {
    const request = ++reportRequest.current
    setReportData(null)
    setIsLoadingReport(true)
    getCustomerTransactionReport(customerId, {
      range,
      startDate: reportStartDate,
      endDate: reportEndDate,
    })
      .then((data) => {
        if (request === reportRequest.current) setReportData(data)
      })
      .catch((err) => {
        if (request !== reportRequest.current) return
        toast.error(err instanceof Error ? err.message : 'Unable to generate Statement.', 'Report Error')
      })
      .finally(() => {
        if (request === reportRequest.current) setIsLoadingReport(false)
      })
  }, [reportStartDate, reportEndDate, toast])

  const handleOpenReport = useCallback((customer, range = 'today') => {
    setReportingCustomer(customer)
    setReportRange(range)
    loadReport(customer._id, range)
  }, [loadReport])

  // Change Date Range Filter in Report Modal
  const handleChangeReportRange = (range) => {
    setReportRange(range)
    if (reportingCustomer) loadReport(reportingCustomer._id, range)
  }

  // Custom date submit
  const handleApplyCustomDate = () => {
    if (reportingCustomer) loadReport(reportingCustomer._id, 'custom')
  }

  // Print Thermal Report (ESC/POS 58mm)
  const handlePrintThermal = () => {
    window.print()
  }

  // Share via WhatsApp
  const handleShareWhatsApp = () => {
    if (!reportData) return
    const c = reportData.customer || {}
    const text = buildAgentCustomerStatementMessage({
      reportData,
      agentName: agent?.name,
    })
    let cleanPhone = (c.phone || '').replace(/[^0-9]/g, '')
    if (cleanPhone.length === 10) cleanPhone = `91${cleanPhone}`

    const url = cleanPhone
      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(text)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`

    window.open(url, '_blank')
  }

  // Totals and balances on this page depend on receipts, so reload when a receipt's status changes.
  useSocketEvent(
    [...TRANSACTION_CHANGE_EVENTS, 'customer:updated'],
    () => {
      fetchCustomers()
    },
    { debounceMs: 300 },
  )

  return (
    <div className="agent-customers-shell">
      <div className="agent-customers-container">
        {/* Top Header */}
        <AgentHeader
          subtitle="Customer Directory"
          user={user}
          agent={agent}
          onNavigateHome={onNavigateHome}
        />

        {/* Directory Content */}
        <main className="agent-customers-main">
          {/* Top Search & Action Toolbar */}
          <div className="agent-customers-toolbar">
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

            <button
              type="button"
              className="agent-customers-add-btn"
              onClick={onNavigateOnboard}
              title="Onboard New Customer"
            >
              <span>+ Onboard</span>
            </button>
          </div>
          <div className="agent-customers-summary-bar">
            <span className="summary-count">
              Showing <strong>{filteredCustomers.length}</strong> of {customers.length} Customers
            </span>
          </div>

          {isLoading ? (
            <div className="agent-customers-loading">
              <Loader />
            </div>
          ) : loadFailed && customers.length === 0 ? (
            <div className="agent-customers-empty">
              <h3>Couldn&apos;t load customers</h3>
              <p>Check your connection and try again.</p>
              <button
                type="button"
                className="empty-action-btn"
                onClick={() => {
                  setIsLoading(true)
                  fetchCustomers().finally(() => setIsLoading(false))
                }}
              >
                Retry
              </button>
            </div>
          ) : filteredCustomers.length === 0 ? (
            <div className="agent-customers-empty">
              <div className="empty-icon-wrap">
                <img src={txMerchantStoreIcon} alt="" width="32" height="32" />
              </div>
              <h3>{customers.length === 0 ? 'No customers yet' : 'No matching customers found'}</h3>
              <p>
                {customers.length === 0
                  ? 'Onboard your first customer to start collecting.'
                  : `No results matching "${searchQuery}". Try a different keyword.`}
              </p>
              {customers.length === 0 ? (
                <button type="button" className="empty-action-btn" onClick={onNavigateOnboard}>
                  Onboard Customer
                </button>
              ) : (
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
                const isPendingApproval = cust.isApproved === false || cust.status === 'P'

                return (
                  <button
                    key={cust._id}
                    type="button"
                    className="agent-customer-card agent-customer-compact"
                    onClick={() => setDetailCustomer(cust)}
                  >
                    <div className="customer-avatar">{initial}</div>
                    <div className="customer-compact-info">
                      <h2 className="customer-name">{cust.name}</h2>
                      <span className="customer-shop-name">
                        {cust.shopName || 'Individual Account'}
                      </span>
                    </div>
                    {(isPendingApproval || cust.pendingUpdate) && (
                      <span className="customer-pending-pill">
                        {isPendingApproval ? 'Pending Approval' : 'Edit Pending'}
                      </span>
                    )}
                    <span className="customer-compact-chevron" aria-hidden="true">›</span>
                  </button>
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
                  <span className="modal-subtitle">ID: {editingCustomer.accountNo}</span>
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
                  <label htmlFor="edit-account-no">Account Number *</label>
                  <input
                    id="edit-account-no"
                    type="text"
                    maxLength={20}
                    value={editAccountNo}
                    onChange={(e) => setEditAccountNo(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="edit-category">Business Category</label>
                  <select
                    id="edit-category"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                  >
                    {CUSTOMER_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="edit-name">Full Name *</label>
                  <input
                    id="edit-name"
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="edit-shop">Business / Shop Name *</label>
                  <input
                    id="edit-shop"
                    type="text"
                    value={editShopName}
                    onChange={(e) => setEditShopName(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="edit-phone">Contact Phone *</label>
                  <PhoneInput value={editPhone} onChange={setEditPhone} />
                </div>

                <div className="form-group">
                  <label htmlFor="edit-email">Email Address</label>
                  <input
                    id="edit-email"
                    type="email"
                    value={editEmail}
                    onChange={(e) => {
                      setEditEmail(e.target.value)
                      if (editEmailVerificationToken) setEditEmailVerificationToken('')
                    }}
                  />
                  {editEmail.trim().toLowerCase() !== (editingCustomer.email || '').trim().toLowerCase() && (
                    <EmailOtpVerify
                      email={editEmail}
                      purpose="customer_email_change"
                      verificationToken={editEmailVerificationToken}
                      onVerified={setEditEmailVerificationToken}
                    />
                  )}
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

                <div className="form-group">
                  <LocationEditField
                    latitude={editLatitude}
                    longitude={editLongitude}
                    disabled={isSavingEdit}
                    onChange={(lat, lng) => {
                      setEditLatitude(lat)
                      setEditLongitude(lng)
                      toast.success('Shop GPS coordinates updated.', 'Location Captured')
                    }}
                    onError={(msg) => toast.error(msg, 'GPS Error')}
                  />
                </div>

                <div className="form-group">
                  <ImageEditField
                    id="edit-customer-photo"
                    label="Owner Photo (optional, JPG/PNG/GIF/WEBP, max 10 MB)"
                    existingUrl={editingCustomer.customerPhotoUrl}
                    previewUrl={editCustomerPhotoPreview}
                    hasReplacement={Boolean(editCustomerPhotoKey)}
                    uploading={uploadingEditPhoto === 'customer'}
                    disabled={isSavingEdit || Boolean(uploadingEditPhoto)}
                    accept={ALLOWED_IMAGE_TYPES.join(',')}
                    onChange={handleEditPhotoChange('customer', 'customer_photo')}
                    onRevert={() => {
                      setEditCustomerPhotoKey(null)
                      setEditCustomerPhotoPreview('')
                    }}
                    alt="owner photo"
                    emptyText="No photo yet"
                  />
                </div>

                <div className="form-group">
                  <ImageEditField
                    id="edit-shop-photo"
                    label="Shop Photo (optional, JPG/PNG/GIF/WEBP, max 10 MB)"
                    existingUrl={editingCustomer.shopPhotoUrl}
                    previewUrl={editShopPhotoPreview}
                    hasReplacement={Boolean(editShopPhotoKey)}
                    uploading={uploadingEditPhoto === 'shop'}
                    disabled={isSavingEdit || Boolean(uploadingEditPhoto)}
                    accept={ALLOWED_IMAGE_TYPES.join(',')}
                    onChange={handleEditPhotoChange('shop', 'shop_photo')}
                    onRevert={() => {
                      setEditShopPhotoKey(null)
                      setEditShopPhotoPreview('')
                    }}
                    alt="shop photo"
                    emptyText="No photo yet"
                  />
                </div>

                {/* Scheme Enrollment Selection */}
                <div className="form-group">
                  <label>
                    Enrolled Schemes *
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
                  {(() => {
                    const origEnrolled = editingCustomer.enrolledSchemes?.map((s) => s.schemeId || s._id) || []
                    const origSchemeIds =
                      origEnrolled.length > 0 ? origEnrolled : (editingCustomer.schemeId ? [editingCustomer.schemeId] : [])
                    const schemesChanged =
                      editEnrolledSchemeIds.length !== origSchemeIds.length ||
                      editEnrolledSchemeIds.some((id) => !origSchemeIds.includes(id)) ||
                      (editingCustomer.enrolledSchemes || []).some(
                        (s) =>
                          String(editSchemeTargets[s.schemeId || s._id] ?? '') !==
                          String(s.monthlyTarget != null ? s.monthlyTarget : 15000),
                      )
                    const origLat = Number.isFinite(editingCustomer.location?.lat) ? editingCustomer.location.lat : null
                    const origLng = Number.isFinite(editingCustomer.location?.lng) ? editingCustomer.location.lng : null
                    const hasChanges =
                      editAccountNo.trim() !== (editingCustomer.accountNo || '').trim() ||
                      editCategory !== (editingCustomer.category || editingCustomer.type || DEFAULT_CUSTOMER_CATEGORY) ||
                      editName.trim() !== (editingCustomer.name || '').trim() ||
                      editShopName.trim() !== (editingCustomer.shopName || '').trim() ||
                      editPhone !== normalizePhoneDigits(editingCustomer.phone || '') ||
                      editEmail.trim().toLowerCase() !== (editingCustomer.email || '').trim().toLowerCase() ||
                      editAddress.trim() !== (editingCustomer.address || '').trim() ||
                      editLatitude !== origLat ||
                      editLongitude !== origLng ||
                      Boolean(editCustomerPhotoKey) ||
                      Boolean(editShopPhotoKey) ||
                      schemesChanged
                    const editEmailChanged =
                      editEmail.trim().toLowerCase() !== (editingCustomer.email || '').trim().toLowerCase()
                    const editOtpPending = editEmailChanged && Boolean(editEmail.trim()) && !editEmailVerificationToken
                    return (
                      <button
                        type="submit"
                        className="modal-save-btn"
                        disabled={isSavingEdit || !hasChanges || editOtpPending}
                        title={
                          !hasChanges
                            ? 'No changes made'
                            : editOtpPending
                              ? 'Complete Email OTP verification to enable saving'
                              : undefined
                        }
                      >
                        {isSavingEdit ? 'Saving & Auditing...' : 'Save Changes'}
                      </button>
                    )
                  })()}
                </div>
              </form>
            </div>
          </div>
        )}

        {/* ===================================================================
            TRANSACTION REPORT / STATEMENT MODAL
            =================================================================== */}
        {reportingCustomer && (
          <div className="agent-cust-modal-backdrop is-report-print" onClick={() => setReportingCustomer(null)}>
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
                  { id: 'week', label: 'Week' },
                  { id: 'month', label: 'Month' },
                  { id: 'year', label: 'Year' },
                  { id: 'custom', label: 'Custom' },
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
                    <Loader />
                  </div>
                ) : !reportData ? (
                  <div className="report-loading">
                    <span>Unable to load statement.</span>
                  </div>
                ) : (
                  <>
                    {/* Screen View of the Statement */}
                    <div className="statement-screen-view">
                      <div className="statement-header-card">
                        <div className="stmt-bank-name">{reportData.bank?.name || '—'}</div>
                        <div className="stmt-period-label">{reportData.period?.label}</div>
                        <div className="stmt-agent-info">
                          Field Agent: {reportData.agent?.name || agent?.name || '—'}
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
                        <div className="summary-title">Statement Summary</div>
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
                          {reportData.summary?.resetAmount > 0 && (
                            <div className="summary-item">
                              <span className="summary-item-label">Reset at start of month</span>
                              <span className="summary-item-val text-rust">-{money(reportData.summary.resetAmount)}</span>
                            </div>
                          )}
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
                    <ThermalCustomerStatementSlip
                      reportData={reportData}
                      agentName={agent?.name}
                      money={money}
                    />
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
                  <span>Print</span>
                </button>

                <button
                  type="button"
                  className="report-btn btn-whatsapp"
                  onClick={handleShareWhatsApp}
                  disabled={isLoadingReport || !reportData}
                >
                  <img src={txShareWhatsappIcon} alt="" width="18" height="18" />
                  <span>Share on WhatsApp</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================
            CUSTOMER DETAILS POPUP MODAL
            ============================================================ */}
        <CustomerCardModal
          customer={detailCustomer}
          onClose={() => setDetailCustomer(null)}
          onStatement={(cust) => {
            setDetailCustomer(null)
            handleOpenReport(cust, 'month')
          }}
          onEdit={(cust) => {
            setDetailCustomer(null)
            handleOpenEdit(cust)
          }}
          onTransact={(cust) => {
            setDetailCustomer(null)
            if (onNavigateTransact) onNavigateTransact(cust._id)
          }}
          onPrintQr={(cust) => {
            setDetailCustomer(null)
            setQrCustomer(cust)
          }}
        />

        {/* ============================================================
            CUSTOMER QR PASS REPRINT MODAL
            ============================================================ */}
        {qrCustomer && (
          <div className="agent-cust-modal-backdrop is-qr-print-modal" onClick={() => setQrCustomer(null)}>
            <div
              className="agent-cust-modal-card"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-labelledby="qr-reprint-title"
            >
              <div className="modal-header">
                <div>
                  <h3 id="qr-reprint-title" className="modal-title">Customer QR Pass</h3>
                  <span className="modal-subtitle">
                    Reprint thermal sticker or share on WhatsApp
                  </span>
                </div>
                <button
                  type="button"
                  className="modal-close-btn"
                  onClick={() => setQrCustomer(null)}
                  aria-label="Close QR pass"
                >
                  ✕
                </button>
              </div>

              <CustomerQrPassCard
                customer={qrCustomer}
                bankName={agent?.bankName || user?.bankName}
                canvasId={`reprint-qr-canvas-${qrCustomer._id}`}
              />
            </div>
          </div>
        )}

        {/* Fixed Bottom Navigation */}
        <AgentBottomNav
          activeTab="customers"
          onNavigateHome={onNavigateHome}
          onNavigateTransact={onNavigateTransact}
          onNavigateCustomers={() => { }}
          onNavigateRoutes={onNavigateRoutes}
          onNavigateLedger={onNavigateLedger}
        />
      </div>
    </div>
  )
}
