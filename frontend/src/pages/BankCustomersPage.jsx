import { useCallback, useEffect, useMemo, useState } from 'react'
import BankShell from '../components/BankShell'
import BankPagination from '../components/BankPagination'
import { initials, money } from '../components/bankShellUtils'
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY } from '../utils/dateFormat'
import {
  getBankCustomers,
  updateBankCustomer,
  setBankCustomerStatus,
  approveCustomerEnrollment,
  rejectCustomerEnrollment,
  approveCustomerUpdate,
  rejectCustomerUpdate,
  reallocateSingleCustomer,
  getBankCustomerTransactionReport,
} from '../services/bankService'
import { useToast } from '../context/ToastContext'
import { googleMapsDirectionsUrl } from '../utils/maps'
import { normalizePhoneDigits, toStoredPhone, validatePhone } from '../utils/validators'
import PhoneInput from '../components/PhoneInput'
import EmailOtpVerify from '../components/EmailOtpVerify'
import ImageEditField from '../components/ImageEditField'
import LocationEditField from '../components/LocationEditField'
import { ALLOWED_IMAGE_TYPES, uploadPhoto, validateImageFile } from '../services/uploadService'
import './BankCustomersPage.css'

const STATUS_FILTERS = [
  { key: 'all', label: 'All Customers' },
  { key: 'pending', label: 'Pending Approvals' },
  { key: 'A', label: 'Active' },
  { key: 'I', label: 'Deactivated' },
  { key: 'R', label: 'Rejected' },
]

function CustomerAvatar({ name, shopName }) {
  const colors = ['bg-indigo', 'bg-orange', 'bg-teal', 'bg-slate', 'bg-amber', 'bg-emerald', 'bg-rose']
  const charCode = (name || 'C').charCodeAt(0) + (shopName || '').length
  const bgClass = colors[charCode % colors.length]
  return (
    <span className={`bcp-avatar ${bgClass}`} aria-hidden="true">
      {initials(name || 'Customer')}
    </span>
  )
}

function StatusBadge({ status, approvalStatus }) {
  if (status === 'I') {
    return <span className="bcp-badge bcp-badge-inactive">Deactivated</span>
  }
  if (status === 'R') {
    return <span className="bcp-badge bcp-badge-rejected">Rejected</span>
  }
  if (status === 'P' || (status !== 'A' && approvalStatus === 'PENDING_ENROLLMENT')) {
    return <span className="bcp-badge bcp-badge-pending">Pending Enrollment</span>
  }
  if (approvalStatus === 'PENDING_UPDATE') {
    return <span className="bcp-badge bcp-badge-warning">Pending Update</span>
  }
  if (status === 'A') {
    return <span className="bcp-badge bcp-badge-active">Active</span>
  }
  return <span className="bcp-badge bcp-badge-neutral">{status || 'Unknown'}</span>
}

export default function BankCustomersPage({ user, onUserUpdated, onLoggedOut, onNavigate }) {
  const { toast } = useToast()

  // Directory Data
  const [customers, setCustomers] = useState([])
  const [counts, setCounts] = useState({
    total: 0,
    active: 0,
    pendingEnrollment: 0,
    pendingUpdate: 0,
    pendingTotal: 0,
    inactive: 0,
    rejected: 0,
  })
  const [agents, setAgents] = useState([])
  const [availableSchemes, setAvailableSchemes] = useState([])
  const [pagination, setPagination] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 1 })
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')

  // Filter States
  const [filter, setFilter] = useState('all')
  const [agentFilter, setAgentFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)

  // Review Approval Modal State
  const [reviewingCustomer, setReviewingCustomer] = useState(null)
  const [rejectionReason, setRejectionReason] = useState('')
  const [isSubmittingReview, setIsSubmittingReview] = useState(false)

  // Direct Edit Modal State
  const [editingCustomer, setEditingCustomer] = useState(null)
  const [editAccountNo, setEditAccountNo] = useState('')
  const [editCategory, setEditCategory] = useState('Retail Daily Pigmy (MBS)')
  const [editName, setEditName] = useState('')
  const [editShopName, setEditShopName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [editEmailVerificationToken, setEditEmailVerificationToken] = useState('')
  const [editAddress, setEditAddress] = useState('')
  const [editLatitude, setEditLatitude] = useState(null)
  const [editLongitude, setEditLongitude] = useState(null)
  const [editAgentId, setEditAgentId] = useState('')
  const [editEnrolledSchemeIds, setEditEnrolledSchemeIds] = useState([])
  const [editSchemeTargets, setEditSchemeTargets] = useState({})
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false)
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

  // Reallocate Customer Modal State
  const [reallocatingCustomer, setReallocatingCustomer] = useState(null)
  const [reallocateTargetAgentId, setReallocateTargetAgentId] = useState('')
  const [reallocateReason, setReallocateReason] = useState('')
  const [isSubmittingRealloc, setIsSubmittingRealloc] = useState(false)

  // Deactivate / Reactivate Modal State
  const [statusTogglingCustomer, setStatusTogglingCustomer] = useState(null)
  const [deactivationReasonInput, setDeactivationReasonInput] = useState('')
  const [isSubmittingStatus, setIsSubmittingStatus] = useState(false)

  // Customer Transaction Report Modal State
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

  // Load Customers Directory
  const loadCustomers = useCallback(
    async () => {
      try {
        const queryParams = {
          page,
          pageSize: 10,
          search: search.trim(),
          agentId: agentFilter,
        }
        if (filter === 'pending') {
          queryParams.approval = 'pending'
        } else if (filter !== 'all') {
          queryParams.status = filter
        }

        const res = await getBankCustomers(queryParams)
        setCustomers(res.customers || [])
        if (res.counts) setCounts(res.counts)
        if (res.agents) setAgents(res.agents)
        if (res.availableSchemes) setAvailableSchemes(res.availableSchemes)
        if (res.pagination) setPagination(res.pagination)
        setError('')
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load customer directory')
      }
    },
    [page, search, agentFilter, filter],
  )

  useEffect(() => {
    let isMounted = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadCustomers().finally(() => {
      if (isMounted) setIsLoading(false)
    })
    return () => {
      isMounted = false
    }
  }, [loadCustomers])

  // Real-time synchronization
  useEffect(() => {
    const handleUpdated = () => {
      loadCustomers()
    }
    window.addEventListener('bank:customers-updated', handleUpdated)
    const handleStorage = (e) => {
      if (e.key === 'billsr:customers-updated') {
        loadCustomers()
      }
    }
    window.addEventListener('storage', handleStorage)

    return () => {
      window.removeEventListener('bank:customers-updated', handleUpdated)
      window.removeEventListener('storage', handleStorage)
    }
  }, [loadCustomers])

  const handleRefresh = () => {
    setIsLoading(true)
    loadCustomers().finally(() => setIsLoading(false))
  }

  // Reset pagination on filter or search changes
  const handleFilterChange = (newFilter) => {
    setFilter(newFilter)
    setPage(1)
  }

  const handleAgentFilterChange = (newAgent) => {
    setAgentFilter(newAgent)
    setPage(1)
  }

  const handleSearchChange = (e) => {
    setSearch(e.target.value)
    setPage(1)
  }

  // --- ACTIONS: Review Enrollment & Update ---
  const handleOpenReview = (cust) => {
    setReviewingCustomer(cust)
    setRejectionReason('')
  }

  const handleApproveEnrollment = async () => {
    if (!reviewingCustomer) return
    setIsSubmittingReview(true)
    try {
      await approveCustomerEnrollment(reviewingCustomer._id)
      toast.success(
        `Customer "${reviewingCustomer.name}" enrollment has been approved. Account is now active.`,
        'Enrollment Approved',
      )
      setReviewingCustomer(null)
      loadCustomers()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to approve enrollment', 'Action Failed')
    } finally {
      setIsSubmittingReview(false)
    }
  }

  const handleRejectEnrollment = async () => {
    if (!reviewingCustomer) return
    if (!rejectionReason.trim()) {
      toast.error('Please specify a rejection reason for compliance records.', 'Reason Required')
      return
    }
    setIsSubmittingReview(true)
    try {
      await rejectCustomerEnrollment(reviewingCustomer._id, rejectionReason.trim())
      toast.success(`Customer enrollment rejected.`, 'Enrollment Rejected')
      setReviewingCustomer(null)
      loadCustomers()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reject enrollment', 'Action Failed')
    } finally {
      setIsSubmittingReview(false)
    }
  }

  const handleApproveUpdate = async () => {
    if (!reviewingCustomer) return
    setIsSubmittingReview(true)
    try {
      await approveCustomerUpdate(reviewingCustomer._id)
      toast.success(
        `Updated customer profile for "${reviewingCustomer.name}" approved and committed to master records.`,
        'Update Approved',
      )
      setReviewingCustomer(null)
      loadCustomers()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to approve update', 'Action Failed')
    } finally {
      setIsSubmittingReview(false)
    }
  }

  const handleRejectUpdate = async () => {
    if (!reviewingCustomer) return
    if (!rejectionReason.trim()) {
      toast.error('Please specify a reason for rejecting the requested changes.', 'Reason Required')
      return
    }
    setIsSubmittingReview(true)
    try {
      await rejectCustomerUpdate(reviewingCustomer._id, rejectionReason.trim())
      toast.success(`Agent customer edits rejected. Master profile preserved.`, 'Update Rejected')
      setReviewingCustomer(null)
      loadCustomers()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reject update', 'Action Failed')
    } finally {
      setIsSubmittingReview(false)
    }
  }

  // --- ACTIONS: Direct Master Edit ---
  const handleOpenEdit = (cust) => {
    setEditingCustomer(cust)
    setEditAccountNo(cust.accountNo || '')
    setEditCategory(cust.type || cust.category || 'Retail Daily Pigmy (MBS)')
    setEditName(cust.name || '')
    setEditShopName(cust.shopName || '')
    setEditPhone(normalizePhoneDigits(cust.phone || ''))
    setEditEmail(cust.email || '')
    setEditEmailVerificationToken('')
    setEditAddress(cust.address || '')
    setEditLatitude(Number.isFinite(cust.location?.lat) ? cust.location.lat : null)
    setEditLongitude(Number.isFinite(cust.location?.lng) ? cust.location.lng : null)
    setEditAgentId(cust.assignedAgent?._id || '')
    setEditCustomerPhotoKey(null)
    setEditShopPhotoKey(null)
    setEditCustomerPhotoPreview('')
    setEditShopPhotoPreview('')
    const enrolledIds = cust.enrolledSchemeIds || []
    setEditEnrolledSchemeIds(enrolledIds)
    const targets = {}
    if (cust.enrolledSchemes) {
      cust.enrolledSchemes.forEach((s) => {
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

  const handleToggleSchemeCheckbox = (schemeId) => {
    setEditEnrolledSchemeIds((prev) =>
      prev.includes(schemeId) ? prev.filter((id) => id !== schemeId) : [...prev, schemeId],
    )
  }

  const handleEditPhotoChange = (field, purpose) => async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const fileErr = validateImageFile(file)
    if (fileErr) {
      toast.error(fileErr, 'Validation Error')
      return
    }
    setUploadingEditPhoto(field)
    try {
      const key = await uploadPhoto(purpose, file)
      const preview = URL.createObjectURL(file)
      if (field === 'customer') {
        setEditCustomerPhotoKey(key)
        setEditCustomerPhotoPreview(preview)
      } else {
        setEditShopPhotoKey(key)
        setEditShopPhotoPreview(preview)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Photo upload failed.', 'Upload Error')
    } finally {
      setUploadingEditPhoto('')
    }
  }

  const handleSaveEdit = async (e) => {
    e.preventDefault()
    if (!editingCustomer) return
    if (!/^[A-Za-z0-9-]{1,20}$/.test(editAccountNo.trim())) {
      toast.error('Account Number is required (1–20 letters, digits, or hyphens).', 'Validation Error')
      return
    }
    if (!editName.trim()) {
      toast.error('Customer name is required', 'Validation Error')
      return
    }
    const phoneErr = validatePhone(editPhone, 'Contact Phone')
    if (phoneErr) {
      toast.error(phoneErr, 'Validation Error')
      return
    }
    if (editEnrolledSchemeIds.length === 0) {
      toast.error('At least one scheme must be enrolled for transactions.', 'Validation Error')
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

    setIsSubmittingEdit(true)
    try {
      await updateBankCustomer(editingCustomer._id, {
        accountNo: editAccountNo.trim(),
        category: editCategory,
        name: editName.trim(),
        shopName: editShopName.trim(),
        phone: toStoredPhone(editPhone),
        email: editEmail.trim(),
        ...(emailChanged && nextEmail && { emailVerificationToken: editEmailVerificationToken }),
        address: editAddress.trim(),
        agentId: editAgentId || undefined,
        enrolledSchemeIds: editEnrolledSchemeIds,
        schemeTargets: editSchemeTargets,
        ...(editCustomerPhotoKey && { customerPhotoUrl: editCustomerPhotoKey }),
        ...(editShopPhotoKey && { shopPhotoUrl: editShopPhotoKey }),
        ...(Number.isFinite(editLatitude) && Number.isFinite(editLongitude) && {
          latitude: editLatitude,
          longitude: editLongitude,
        }),
      })
      toast.success(`Master details for "${editName}" updated successfully.`, 'Customer Updated')
      setEditingCustomer(null)
      loadCustomers()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update customer', 'Update Error')
    } finally {
      setIsSubmittingEdit(false)
    }
  }

  // --- ACTIONS: Reallocate Single Customer ---
  const handleOpenReallocate = (cust) => {
    setReallocatingCustomer(cust)
    setReallocateTargetAgentId('')
    setReallocateReason('')
  }

  const handleSaveReallocate = async (e) => {
    e.preventDefault()
    if (!reallocatingCustomer) return
    if (!reallocateTargetAgentId) {
      toast.error('Please select the target agent for reallocation', 'Agent Required')
      return
    }

    setIsSubmittingRealloc(true)
    try {
      await reallocateSingleCustomer(reallocatingCustomer._id, {
        targetAgentId: reallocateTargetAgentId,
        reason: reallocateReason.trim() || 'Administrative route rebalance',
      })
      toast.success(
        `Customer "${reallocatingCustomer.name}" successfully reallocated to target agent.`,
        'Reallocation Complete',
      )
      setReallocatingCustomer(null)
      loadCustomers()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Reallocation failed', 'Error')
    } finally {
      setIsSubmittingRealloc(false)
    }
  }

  // --- ACTIONS: Deactivate / Reactivate ---
  const handleOpenStatusToggle = (cust) => {
    setStatusTogglingCustomer(cust)
    setDeactivationReasonInput(cust.deactivationReason || '')
  }

  const handleConfirmStatusToggle = async () => {
    if (!statusTogglingCustomer) return
    const isCurrentlyActive = statusTogglingCustomer.status === 'A'
    const nextStatus = isCurrentlyActive ? 'I' : 'A'

    if (nextStatus === 'I' && !deactivationReasonInput.trim()) {
      toast.error('Please enter a reason for account deactivation.', 'Reason Required')
      return
    }

    setIsSubmittingStatus(true)
    try {
      await setBankCustomerStatus(statusTogglingCustomer._id, {
        status: nextStatus,
        reason: deactivationReasonInput.trim() || 'Bank administrative action',
      })
      toast.success(
        `Customer account has been ${nextStatus === 'I' ? 'deactivated' : 'reactivated'}.`,
        'Status Updated',
      )
      setStatusTogglingCustomer(null)
      loadCustomers()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Status update failed', 'Error')
    } finally {
      setIsSubmittingStatus(false)
    }
  }

  // --- ACTIONS: Transaction Statement & Report ---
  const handleOpenReport = (cust, range = 'today') => {
    setReportingCustomer(cust)
    setReportRange(range)
    setIsLoadingReport(true)

    getBankCustomerTransactionReport(cust._id, {
      range,
      startDate: reportStartDate,
      endDate: reportEndDate,
    })
      .then((data) => {
        setReportData(data)
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : 'Unable to compile statement', 'Report Error')
      })
      .finally(() => {
        setIsLoadingReport(false)
      })
  }

  const handleChangeReportRange = (range) => {
    setReportRange(range)
    if (!reportingCustomer) return
    setIsLoadingReport(true)
    getBankCustomerTransactionReport(reportingCustomer._id, {
      range,
      startDate: reportStartDate,
      endDate: reportEndDate,
    })
      .then((data) => {
        setReportData(data)
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : 'Unable to compile statement', 'Report Error')
      })
      .finally(() => {
        setIsLoadingReport(false)
      })
  }

  const handleApplyCustomDate = () => {
    if (!reportingCustomer) return
    setIsLoadingReport(true)
    getBankCustomerTransactionReport(reportingCustomer._id, {
      range: 'custom',
      startDate: reportStartDate,
      endDate: reportEndDate,
    })
      .then((data) => {
        setReportData(data)
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : 'Unable to compile statement', 'Report Error')
      })
      .finally(() => {
        setIsLoadingReport(false)
      })
  }

  const handlePrintReport = () => {
    window.print()
  }

  const handleShareWhatsApp = () => {
    if (!reportData || !reportingCustomer) return
    const phone = (reportingCustomer.phone || '').replace(/\D/g, '')
    const cleanPhone = phone.length === 10 ? `91${phone}` : phone

    const lines = [
      `*BANK TRANSACTION STATEMENT*`,
      `*${reportData.bank?.name || 'Bank of Maharashtra'}*`,
      `--------------------------------`,
      `*Customer:* ${reportData.customer?.name} (${reportData.customer?.shopName || 'Retail'})`,
      `*Account:* ${reportData.customer?.accountNo}`,
      `*Period:* ${reportData.period?.label}`,
      `*Assigned Agent:* ${reportData.customer?.assignedAgent?.name || 'Agent'}`,
      `--------------------------------`,
      `*Opening Balance:* ${money(reportData.openingBalance)}`,
      `*Cash Receipts (+):* ${money(reportData.summary?.receipts?.cash)} (${reportData.summary?.receipts?.cashCount || 0} tx)`,
      `*Transfer Receipts (+):* ${money(reportData.summary?.receipts?.transfer)} (${reportData.summary?.receipts?.transferCount || 0} tx)`,
      `*Total Receipts (CR):* ${money(reportData.summary?.receipts?.total)}`,
      `*Cash Payments (-):* ${money(reportData.summary?.payments?.cash)} (${reportData.summary?.payments?.cashCount || 0} tx)`,
      `*Transfer Payments (-):* ${money(reportData.summary?.payments?.transfer)} (${reportData.summary?.payments?.transferCount || 0} tx)`,
      `*Total Payments (DR):* ${money(reportData.summary?.payments?.total)}`,
      `--------------------------------`,
      `*Net Movement:* ${money(reportData.summary?.netDifference)}`,
      `*Closing Balance:* ${money(reportData.summary?.closingBalance)}`,
      `*Total Records:* ${reportData.summary?.totalTransactions || 0}`,
      `--------------------------------`,
      `_Generated on ${formatDateDDMMYYYY(new Date())} by Bank Portal._`,
    ]

    const text = encodeURIComponent(lines.join('\n'))
    const url = cleanPhone ? `https://wa.me/${cleanPhone}?text=${text}` : `https://wa.me/?text=${text}`
    window.open(url, '_blank')
  }

  const handleCopySummary = () => {
    if (!reportData || !reportingCustomer) return
    const summaryText = [
      `STATEMENT: ${reportData.customer?.name} (${reportData.customer?.accountNo})`,
      `Period: ${reportData.period?.label}`,
      `Opening Balance: ${money(reportData.openingBalance)}`,
      `Receipts (CR): ${money(reportData.summary?.receipts?.total)} (Cash: ${money(reportData.summary?.receipts?.cash)}, Transfer: ${money(reportData.summary?.receipts?.transfer)})`,
      `Payments (DR): ${money(reportData.summary?.payments?.total)} (Cash: ${money(reportData.summary?.payments?.cash)}, Transfer: ${money(reportData.summary?.payments?.transfer)})`,
      `Net Movement: ${money(reportData.summary?.netDifference)}`,
      `Closing Balance: ${money(reportData.summary?.closingBalance)}`,
    ].join('\n')

    navigator.clipboard
      .writeText(summaryText)
      .then(() => toast.success('Statement summary copied to clipboard.', 'Copied'))
      .catch(() => toast.error('Unable to copy to clipboard', 'Error'))
  }

  // Schemes lookup helper
  const schemeLookup = useMemo(() => {
    const map = new Map()
    availableSchemes.forEach((s) => map.set(s._id, s.name))
    return map
  }, [availableSchemes])

  return (
    <BankShell
      active="customers"
      displayName={user?.name || 'Bank Administrator'}
      onLoggedOut={onLoggedOut}
      onNavigate={onNavigate}
      onUserUpdated={onUserUpdated}
      user={user}
    >
      <div className="bcp-container">
        {/* Page Header */}
        <header className="bcp-header">
          <div className="bcp-title-group">
            <div className="bcp-badge-bar">
              <span className="bcp-portal-tag">CORE BANKING OPERATIONS</span>
              {counts.pendingTotal > 0 && (
                <span className="bcp-pending-pulse">
                  {counts.pendingTotal} Pending Approval{counts.pendingTotal > 1 ? 's' : ''}
                </span>
              )}
            </div>
            <h1 className="bcp-title">Customer Portfolio &amp; Route Directory</h1>
            <p className="bcp-subtitle">
              Verify customer onboarding, inspect scheme passbook balances, authorize field edits, reallocate agent routes,
              and audit transactional ledgers.
            </p>
          </div>

          <div className="bcp-header-actions">
            <button
              type="button"
              className="bcp-btn bcp-btn-secondary"
              onClick={handleRefresh}
              title="Refresh directory"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
              </svg>
              <span>Refresh</span>
            </button>
          </div>
        </header>

        {/* KPI Cards */}
        <div className="bcp-kpi-grid">
          <div className="bcp-kpi-card">
            <div className="bcp-kpi-icon bcp-icon-blue">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </div>
            <div className="bcp-kpi-content">
              <span className="bcp-kpi-label">Total Accounts</span>
              <span className="bcp-kpi-value">{counts.total.toLocaleString()}</span>
              <span className="bcp-kpi-sub">Enrolled Merchants</span>
            </div>
          </div>

          <div className="bcp-kpi-card">
            <div className="bcp-kpi-icon bcp-icon-emerald">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
            </div>
            <div className="bcp-kpi-content">
              <span className="bcp-kpi-label">Active Route Merchants</span>
              <span className="bcp-kpi-value">{counts.active.toLocaleString()}</span>
              <span className="bcp-kpi-sub">Field Transactions Authorized</span>
            </div>
          </div>

          <div className={`bcp-kpi-card ${counts.pendingTotal > 0 ? 'is-warning-card' : ''}`}>
            <div className="bcp-kpi-icon bcp-icon-amber">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
            </div>
            <div className="bcp-kpi-content">
              <span className="bcp-kpi-label">Pending Approvals</span>
              <span className="bcp-kpi-value text-amber">{counts.pendingTotal.toLocaleString()}</span>
              <span className="bcp-kpi-sub">
                {counts.pendingEnrollment} New • {counts.pendingUpdate} Edits
              </span>
            </div>
          </div>

          <div className="bcp-kpi-card">
            <div className="bcp-kpi-icon bcp-icon-slate">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
              </svg>
            </div>
            <div className="bcp-kpi-content">
              <span className="bcp-kpi-label">Deactivated / Suspended</span>
              <span className="bcp-kpi-value">{counts.inactive.toLocaleString()}</span>
              <span className="bcp-kpi-sub">{counts.rejected} Rejected Requests</span>
            </div>
          </div>
        </div>

        {/* Filter & Search Toolbar */}
        <div className="bcp-toolbar">
          <div className="bcp-filter-tabs">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`bcp-tab-btn ${filter === f.key ? 'is-active' : ''}`}
                onClick={() => handleFilterChange(f.key)}
              >
                <span>{f.label}</span>
                {f.key === 'pending' && counts.pendingTotal > 0 && (
                  <span className="bcp-tab-count">{counts.pendingTotal}</span>
                )}
                {f.key === 'all' && <span className="bcp-tab-count-sub">{counts.total}</span>}
              </button>
            ))}
          </div>

          <div className="bcp-controls-row">
            {/* Agent Route Selector */}
            <div className="bcp-select-group">
              <label htmlFor="bcp-agent-select" className="bcp-select-label">
                Field Agent:
              </label>
              <select
                id="bcp-agent-select"
                className="bcp-select"
                value={agentFilter}
                onChange={(e) => handleAgentFilterChange(e.target.value)}
              >
                <option value="all">All Agents ({agents.length})</option>
                {agents.map((ag) => (
                  <option key={ag._id} value={ag._id}>
                    {ag.name} ({ag.agentCode})
                  </option>
                ))}
              </select>
            </div>

            {/* Search Box */}
            <div className="bcp-search-box">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                type="search"
                className="bcp-search-input"
                placeholder="Search by customer, shop, phone, account..."
                value={search}
                onChange={handleSearchChange}
              />
              {search && (
                <button type="button" className="bcp-clear-btn" onClick={() => setSearch('')} title="Clear search">
                  &times;
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Error Banner */}
        {error && (
          <div className="bcp-error-banner" role="alert">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <span>{error}</span>
            <button type="button" onClick={() => loadCustomers()}>
              Retry
            </button>
          </div>
        )}

        {/* Customers Table Card */}
        <div className="bcp-table-card">
          {isLoading ? (
            <div className="bcp-loading-state">
              <div className="bcp-spinner" />
              <span>Loading customer portfolio...</span>
            </div>
          ) : customers.length === 0 ? (
            <div className="bcp-empty-state">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.5">
                <circle cx="12" cy="12" r="10" />
                <line x1="8" y1="12" x2="16" y2="12" />
              </svg>
              <h3>No Customers Found</h3>
              <p>No customer records match the current filter or search criteria.</p>
              {(search || filter !== 'all' || agentFilter !== 'all') && (
                <button
                  type="button"
                  className="bcp-btn bcp-btn-secondary"
                  onClick={() => {
                    setSearch('')
                    setFilter('all')
                    setAgentFilter('all')
                  }}
                >
                  Reset Filters
                </button>
              )}
            </div>
          ) : (
            <div className="bcp-table-responsive">
              <table className="bcp-table">
                <thead>
                  <tr>
                    <th>Merchant Account</th>
                    <th>Contact &amp; Location</th>
                    <th>Assigned Agent</th>
                    <th>Enrolled Schemes &amp; Balances</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((cust) => {
                    const isPending =
                      cust.status !== 'I' &&
                      cust.status !== 'R' &&
                      (cust.status === 'P' ||
                        (cust.status !== 'A' && cust.approvalStatus === 'PENDING_ENROLLMENT') ||
                        cust.approvalStatus === 'PENDING_UPDATE' ||
                        Boolean(cust.pendingUpdate))

                    return (
                      <tr key={cust._id} className={isPending ? 'is-pending-row' : ''}>
                        {/* Merchant Details */}
                        <td>
                          <div className="bcp-cell-merchant">
                            <CustomerAvatar name={cust.name} shopName={cust.shopName} />
                            <div className="bcp-merchant-info">
                              <span className="bcp-cust-name">{cust.name}</span>
                              <span className="bcp-shop-name">{cust.shopName || 'Retail Merchant'}</span>
                              <span className="bcp-acct-code">{cust.accountNo}</span>
                            </div>
                          </div>
                        </td>

                        {/* Contact & Location */}
                        <td>
                          <div className="bcp-cell-contact">
                            <div className="bcp-phone-row">
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                              </svg>
                              {cust.phone ? (
                                <a href={`tel:${cust.phone}`} style={{ color: 'inherit', textDecoration: 'none' }} title={`Call ${cust.phone}`}>
                                  {cust.phone}
                                </a>
                              ) : (
                                <span>—</span>
                              )}
                            </div>
                            {cust.email && <span className="bcp-sub-text">{cust.email}</span>}
                            {cust.address && (
                              googleMapsDirectionsUrl(cust.location)
                                ? <a className="bcp-address-text" href={googleMapsDirectionsUrl(cust.location)} target="_blank" rel="noopener noreferrer" title="Open in Google Maps">{cust.address}</a>
                                : <span className="bcp-address-text">{cust.address}</span>
                            )}
                            {(cust.phone || googleMapsDirectionsUrl(cust.location)) && (
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                                {cust.phone && (
                                  <a
                                    href={`tel:${cust.phone}`}
                                    style={{ fontSize: 11, fontWeight: 600, color: '#38bdf8', textDecoration: 'none' }}
                                  >
                                    📞 Call
                                  </a>
                                )}
                                {googleMapsDirectionsUrl(cust.location) && (
                                  <a
                                    href={googleMapsDirectionsUrl(cust.location)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ fontSize: 11, fontWeight: 600, color: '#34d399', textDecoration: 'none' }}
                                  >
                                    🧭 Navigate
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* Assigned Agent */}
                        <td>
                          <div className="bcp-cell-agent">
                            {cust.assignedAgent ? (
                              <>
                                <span className="bcp-agent-name">{cust.assignedAgent.name}</span>
                                <span className="bcp-agent-id">ID: {cust.assignedAgent.agentCode}</span>
                              </>
                            ) : (
                              <span className="bcp-unassigned-tag">Unassigned</span>
                            )}
                          </div>
                        </td>

                        {/* Schemes & Balances */}
                        <td>
                          <div className="bcp-cell-schemes">
                            <div className="bcp-scheme-tags">
                              {cust.enrolledSchemes && cust.enrolledSchemes.length > 0 ? (
                                cust.enrolledSchemes.map((s) => (
                                  <span
                                    key={s._id}
                                    className="bcp-scheme-pill"
                                    title={`Balance: ${money(s.balance)} • Monthly Target: ${money(s.monthlyTarget)}`}
                                  >
                                    <strong>{s.name}</strong>: {money(s.balance)}
                                    {s.monthlyTarget != null && (
                                      <span className="bcp-pill-target"> (Target: {money(s.monthlyTarget)}/mo)</span>
                                    )}
                                  </span>
                                ))
                              ) : (
                                <span className="bcp-no-schemes">No active schemes</span>
                              )}
                            </div>
                            <div className="bcp-total-bal-row">
                              <span>Total Ledger Balance:</span>
                              <strong>{money(cust.totalBalance)}</strong>
                            </div>
                          </div>
                        </td>

                        {/* Status */}
                        <td>
                          <div className="bcp-cell-status">
                            <StatusBadge status={cust.status} approvalStatus={cust.approvalStatus} />
                            {cust.approvalStatus === 'PENDING_UPDATE' && (
                              <span className="bcp-update-note">Agent edited profile</span>
                            )}
                            {cust.status === 'I' && cust.deactivationReason && (
                              <span className="bcp-reason-hint" title={cust.deactivationReason}>
                                {cust.deactivationReason}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Actions */}
                        <td>
                          <div className="bcp-actions-cell">
                            {/* Review Button for Pending Items */}
                            {isPending && (
                              <button
                                type="button"
                                className="bcp-action-btn bcp-btn-review"
                                onClick={() => handleOpenReview(cust)}
                                title="Review agent enrollment or edits"
                              >
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                  <circle cx="12" cy="12" r="3" />
                                </svg>
                                <span>Review</span>
                              </button>
                            )}

                            {/* Statement / Report Button */}
                            <button
                              type="button"
                              className="bcp-action-btn bcp-btn-report"
                              onClick={() => handleOpenReport(cust, 'today')}
                              title="Generate customer transaction statement"
                            >
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                <polyline points="14 2 14 8 20 8" />
                                <line x1="16" y1="13" x2="8" y2="13" />
                                <line x1="16" y1="17" x2="8" y2="17" />
                                <polyline points="10 9 9 9 8 9" />
                              </svg>
                              <span>Statement</span>
                            </button>

                            {/* Edit Details */}
                            <button
                              type="button"
                              className="bcp-icon-action"
                              onClick={() => handleOpenEdit(cust)}
                              title="Edit customer master details"
                              aria-label="Edit customer details"
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                              </svg>
                            </button>

                            {/* Reallocate Agent */}
                            <button
                              type="button"
                              className="bcp-icon-action"
                              onClick={() => handleOpenReallocate(cust)}
                              title="Reallocate customer to another agent"
                              aria-label="Reallocate customer"
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <polyline points="17 1 21 5 17 9" />
                                <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                                <polyline points="7 23 3 19 7 15" />
                                <path d="M21 13v2a4 4 0 0 1-4 4H3" />
                              </svg>
                            </button>

                            {/* Deactivate / Reactivate */}
                            <button
                              type="button"
                              className={`bcp-icon-action ${cust.status === 'A' ? 'is-danger-action' : 'is-success-action'}`}
                              onClick={() => handleOpenStatusToggle(cust)}
                              title={cust.status === 'A' ? 'Deactivate account' : 'Reactivate account'}
                              aria-label={cust.status === 'A' ? 'Deactivate account' : 'Reactivate account'}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                                <line x1="12" y1="2" x2="12" y2="12" />
                              </svg>
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination Footer */}
          {pagination.totalPages > 1 && (
            <BankPagination
              summary={`Showing page ${pagination.page} of ${pagination.totalPages} (${pagination.total} customers)`}
              page={pagination.page}
              totalPages={pagination.totalPages}
              onPageChange={setPage}
            />
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* MODAL 1: REVIEW ENROLLMENT & UPDATE                                       */}
      {/* ========================================================================= */}
      {reviewingCustomer && (
        <div className="bcp-modal-backdrop" onClick={() => setReviewingCustomer(null)}>
          <div className="bcp-modal-card bcp-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="bcp-modal-header">
              <div className="bcp-modal-title-wrap">
                <span className="bcp-modal-tag">AUTHORIZATION REQUIRED</span>
                <h3>
                  {reviewingCustomer.approvalStatus === 'PENDING_UPDATE' || reviewingCustomer.pendingUpdate
                    ? 'Review Customer Profile Changes'
                    : 'Authorize New Customer Enrollment'}
                </h3>
              </div>
              <button
                type="button"
                className="bcp-close-btn"
                onClick={() => setReviewingCustomer(null)}
                aria-label="Close dialog"
              >
                &times;
              </button>
            </div>

            <div className="bcp-modal-body">
              {reviewingCustomer.approvalStatus === 'PENDING_UPDATE' || reviewingCustomer.pendingUpdate ? (
                // UPDATE COMPARISON VIEW
                <div className="bcp-review-diff-container">
                  <p className="bcp-review-instruction">
                    The assigned field agent (<strong>{reviewingCustomer.assignedAgent?.name || 'Agent'}</strong>) has
                    submitted edits for this customer profile. Compare the current verified records against the proposed
                    changes:
                  </p>

                  <div className="bcp-diff-table-wrap">
                    <table className="bcp-diff-table">
                      <thead>
                        <tr>
                          <th>Field</th>
                          <th>Current Bank Record</th>
                          <th>Proposed Agent Changes</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>Customer Name</td>
                          <td>{reviewingCustomer.name}</td>
                          <td className={reviewingCustomer.pendingUpdate?.name ? 'is-changed' : ''}>
                            {reviewingCustomer.pendingUpdate?.name || reviewingCustomer.name}
                          </td>
                        </tr>
                        <tr>
                          <td>Shop / Trade Name</td>
                          <td>{reviewingCustomer.shopName || '—'}</td>
                          <td className={reviewingCustomer.pendingUpdate?.shop_name !== undefined ? 'is-changed' : ''}>
                            {reviewingCustomer.pendingUpdate?.shop_name ?? reviewingCustomer.shopName ?? '—'}
                          </td>
                        </tr>
                        <tr>
                          <td>Phone Number</td>
                          <td>{reviewingCustomer.phone}</td>
                          <td className={reviewingCustomer.pendingUpdate?.phone ? 'is-changed' : ''}>
                            {reviewingCustomer.pendingUpdate?.phone || reviewingCustomer.phone}
                          </td>
                        </tr>
                        <tr>
                          <td>Email Address</td>
                          <td>{reviewingCustomer.email || '—'}</td>
                          <td className={reviewingCustomer.pendingUpdate?.email !== undefined ? 'is-changed' : ''}>
                            {reviewingCustomer.pendingUpdate?.email ?? reviewingCustomer.email ?? '—'}
                          </td>
                        </tr>
                        <tr>
                          <td>Physical Address</td>
                          <td>{reviewingCustomer.address || '—'}</td>
                          <td className={reviewingCustomer.pendingUpdate?.address !== undefined ? 'is-changed' : ''}>
                            {reviewingCustomer.pendingUpdate?.address ?? reviewingCustomer.address ?? '—'}
                          </td>
                        </tr>
                        {reviewingCustomer.pendingUpdate?.enrolledSchemeIds && (
                          <tr>
                            <td>Enrolled Schemes</td>
                            <td>
                              {reviewingCustomer.enrolledSchemes
                                ?.map((s) => `${s.name} (${money(s.monthlyTarget)}/mo)`)
                                .join(', ') || 'None'}
                            </td>
                            <td className="is-changed">
                              {reviewingCustomer.pendingUpdate.enrolledSchemeIds
                                .map((id) => {
                                  const sName = schemeLookup.get(id) || id
                                  const sTarget = reviewingCustomer.pendingUpdate.schemeTargets?.[id]
                                  return sTarget ? `${sName} (${money(sTarget)}/mo)` : sName
                                })
                                .join(', ')}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Rejection reason input */}
                  <div className="bcp-rejection-field">
                    <label htmlFor="bcp-reject-reason">
                      Rejection Justification <span className="bcp-muted">(required only if rejecting)</span>:
                    </label>
                    <input
                      id="bcp-reject-reason"
                      type="text"
                      className="bcp-form-input"
                      placeholder="e.g. Phone number does not match submitted Aadhaar KYC..."
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                    />
                  </div>

                  <div className="bcp-modal-actions">
                    <button
                      type="button"
                      className="bcp-btn bcp-btn-danger"
                      disabled={isSubmittingReview}
                      onClick={handleRejectUpdate}
                    >
                      {isSubmittingReview ? 'Processing...' : 'Reject Changes'}
                    </button>
                    <button
                      type="button"
                      className="bcp-btn bcp-btn-primary"
                      disabled={isSubmittingReview}
                      onClick={handleApproveUpdate}
                    >
                      {isSubmittingReview ? 'Processing...' : 'Approve & Commit Changes'}
                    </button>
                  </div>
                </div>
              ) : (
                // NEW ENROLLMENT REVIEW
                <div className="bcp-review-enrollment-container">
                  <div className="bcp-enroll-info-card">
                    <div className="bcp-enroll-grid">
                      <div>
                        <span className="bcp-label">Merchant Name</span>
                        <strong>{reviewingCustomer.name}</strong>
                      </div>
                      <div>
                        <span className="bcp-label">Shop / Enterprise</span>
                        <strong>{reviewingCustomer.shopName || 'Retail Daily Store'}</strong>
                      </div>
                      <div>
                        <span className="bcp-label">Contact Phone</span>
                        <strong>{reviewingCustomer.phone}</strong>
                      </div>
                      <div>
                        <span className="bcp-label">Account Code</span>
                        <strong>{reviewingCustomer.accountNo}</strong>
                      </div>
                      <div>
                        <span className="bcp-label">Assigned Route Agent</span>
                        <strong>{reviewingCustomer.assignedAgent?.name || 'Unassigned'}</strong>
                      </div>
                      <div>
                        <span className="bcp-label">Address</span>
                        <span>{reviewingCustomer.address || 'Local Route Market'}</span>
                      </div>
                    </div>

                    <div className="bcp-enroll-schemes-box">
                      <span className="bcp-label">Enrolled Scheme(s) for Route Collection:</span>
                      <div className="bcp-scheme-tags" style={{ marginTop: '6px' }}>
                        {reviewingCustomer.enrolledSchemes && reviewingCustomer.enrolledSchemes.length > 0 ? (
                          reviewingCustomer.enrolledSchemes.map((s) => (
                            <span key={s._id} className="bcp-scheme-pill">
                              {s.name} • <strong>Target: {money(s.monthlyTarget)}/mo</strong> (Opening: {money(s.balance)})
                            </span>
                          ))
                        ) : (
                          <span className="bcp-muted">No schemes enrolled</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <p className="bcp-approval-notice">
                    Approving this enrollment will immediately authorize the field agent to collect deposits and service
                    transactions for this merchant.
                  </p>

                  <div className="bcp-rejection-field">
                    <label htmlFor="bcp-enroll-reject-reason">
                      Rejection Reason <span className="bcp-muted">(required only if rejecting)</span>:
                    </label>
                    <input
                      id="bcp-enroll-reject-reason"
                      type="text"
                      className="bcp-form-input"
                      placeholder="e.g. KYC verification pending or merchant outside service jurisdiction..."
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                    />
                  </div>

                  <div className="bcp-modal-actions">
                    <button
                      type="button"
                      className="bcp-btn bcp-btn-danger"
                      disabled={isSubmittingReview}
                      onClick={handleRejectEnrollment}
                    >
                      {isSubmittingReview ? 'Processing...' : 'Reject Enrollment'}
                    </button>
                    <button
                      type="button"
                      className="bcp-btn bcp-btn-primary"
                      disabled={isSubmittingReview}
                      onClick={handleApproveEnrollment}
                    >
                      {isSubmittingReview ? 'Processing...' : 'Authorize & Approve Account'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: DIRECT BANK MASTER EDIT                                          */}
      {/* ========================================================================= */}
      {editingCustomer && (
        <div className="bcp-modal-backdrop" onClick={() => setEditingCustomer(null)}>
          <div className="bcp-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="bcp-modal-header">
              <div className="bcp-modal-title-wrap">
                <span className="bcp-modal-tag">MASTER REGISTER</span>
                <h3>Edit Customer Details</h3>
              </div>
              <button
                type="button"
                className="bcp-close-btn"
                onClick={() => setEditingCustomer(null)}
                aria-label="Close dialog"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="bcp-modal-form">
              <div className="bcp-form-row">
                <div className="bcp-form-group">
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
                <div className="bcp-form-group">
                  <label htmlFor="edit-category">Business Category</label>
                  <select
                    id="edit-category"
                    className="bcp-form-select"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                  >
                    <option value="Retail Daily Pigmy (MBS)">Retail Daily Pigmy (MBS)</option>
                    <option value="Grocery / Provisions">Grocery / Provisions</option>
                    <option value="Textile / Garments">Textile / Garments</option>
                    <option value="Electronics / Mobile">Electronics / Mobile</option>
                    <option value="Medical / Pharmacy">Medical / Pharmacy</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>

              <div className="bcp-form-row">
                <div className="bcp-form-group">
                  <label htmlFor="edit-name">Full Customer Name *</label>
                  <input
                    id="edit-name"
                    type="text"
                    required
                    className="bcp-form-input"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                  />
                </div>
                <div className="bcp-form-group">
                  <label htmlFor="edit-shop">Shop / Enterprise Name</label>
                  <input
                    id="edit-shop"
                    type="text"
                    className="bcp-form-input"
                    value={editShopName}
                    onChange={(e) => setEditShopName(e.target.value)}
                  />
                </div>
              </div>

              <div className="bcp-form-row">
                <div className="bcp-form-group">
                  <label htmlFor="edit-phone">Mobile Phone Number *</label>
                  <PhoneInput id="edit-phone" value={editPhone} onChange={setEditPhone} />
                </div>
                <div className="bcp-form-group">
                  <label htmlFor="edit-email">Email Address</label>
                  <input
                    id="edit-email"
                    type="email"
                    className="bcp-form-input"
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
              </div>

              <div className="bcp-form-group">
                <label htmlFor="edit-address">Store / Physical Address</label>
                <textarea
                  id="edit-address"
                  rows={2}
                  className="bcp-form-textarea"
                  value={editAddress}
                  onChange={(e) => setEditAddress(e.target.value)}
                />
              </div>

              <div className="bcp-form-group">
                <LocationEditField
                  latitude={editLatitude}
                  longitude={editLongitude}
                  disabled={isSubmittingEdit}
                  onChange={(lat, lng) => {
                    setEditLatitude(lat)
                    setEditLongitude(lng)
                    toast.success('Shop GPS coordinates updated.', 'Location Captured')
                  }}
                  onError={(msg) => toast.error(msg, 'GPS Error')}
                />
              </div>

              <div className="bcp-form-row">
                <div className="bcp-form-group">
                  <ImageEditField
                    id="edit-customer-photo"
                    label="Owner Photo (optional, JPG/PNG/GIF/WEBP, max 2 MB)"
                    existingUrl={editingCustomer.customerPhotoUrl}
                    previewUrl={editCustomerPhotoPreview}
                    hasReplacement={Boolean(editCustomerPhotoKey)}
                    uploading={uploadingEditPhoto === 'customer'}
                    disabled={isSubmittingEdit || Boolean(uploadingEditPhoto)}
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
                <div className="bcp-form-group">
                  <ImageEditField
                    id="edit-shop-photo"
                    label="Shop Photo (optional, JPG/PNG/GIF/WEBP, max 2 MB)"
                    existingUrl={editingCustomer.shopPhotoUrl}
                    previewUrl={editShopPhotoPreview}
                    hasReplacement={Boolean(editShopPhotoKey)}
                    uploading={uploadingEditPhoto === 'shop'}
                    disabled={isSubmittingEdit || Boolean(uploadingEditPhoto)}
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
              </div>

              <div className="bcp-form-group">
                <label htmlFor="edit-agent">Assigned Field Agent</label>
                <select
                  id="edit-agent"
                  className="bcp-form-select"
                  value={editAgentId}
                  onChange={(e) => setEditAgentId(e.target.value)}
                >
                  <option value="">-- Leave Unassigned --</option>
                  {agents.map((ag) => (
                    <option key={ag._id} value={ag._id}>
                      {ag.name} ({ag.agentCode})
                    </option>
                  ))}
                </select>
              </div>

              {/* Scheme Enrollments */}
              <div className="bcp-form-group">
                <label className="bcp-group-title">Enrolled Deposit / Loan Schemes *</label>
                <p className="bcp-field-hint">
                  Only enrolled schemes are available for the field agent to execute collections or payouts.
                </p>
                <div className="bcp-checkbox-grid">
                  {availableSchemes.map((s) => {
                    const isChecked = editEnrolledSchemeIds.includes(s._id)
                    const targetVal = editSchemeTargets[s._id] !== undefined ? editSchemeTargets[s._id] : 15000
                    return (
                      <div key={s._id} className={`bcp-checkbox-card ${isChecked ? 'is-checked' : ''}`}>
                        <label className="bcp-checkbox-card-head">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleSchemeCheckbox(s._id)}
                          />
                          <div className="bcp-cb-info">
                            <span className="bcp-cb-name">{s.name}</span>
                            <span className="bcp-cb-desc">{s.description || 'Active Banking Scheme'}</span>
                          </div>
                        </label>

                        {/* Individual Scheme Monthly Target */}
                        {isChecked && (
                          <div className="bcp-scheme-target-edit-row">
                            <label htmlFor={`bcp-target-${s._id}`}>Monthly Target:</label>
                            <div className="bcp-target-input-wrap">
                              <span>₹</span>
                              <input
                                id={`bcp-target-${s._id}`}
                                type="number"
                                min="500"
                                step="500"
                                value={targetVal}
                                onChange={(e) => handleEditSchemeTargetChange(s._id, e.target.value)}
                                placeholder="15000"
                              />
                              <span>/mo</span>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>

              <div className="bcp-modal-actions">
                <button
                  type="button"
                  className="bcp-btn bcp-btn-secondary"
                  disabled={isSubmittingEdit}
                  onClick={() => setEditingCustomer(null)}
                >
                  Cancel
                </button>
                {(() => {
                  const origSchemeIds = editingCustomer.enrolledSchemeIds || []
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
                    editCategory !== (editingCustomer.type || editingCustomer.category || 'Retail Daily Pigmy (MBS)') ||
                    editName.trim() !== (editingCustomer.name || '').trim() ||
                    editShopName.trim() !== (editingCustomer.shopName || '').trim() ||
                    editPhone !== normalizePhoneDigits(editingCustomer.phone || '') ||
                    editEmail.trim().toLowerCase() !== (editingCustomer.email || '').trim().toLowerCase() ||
                    editAddress.trim() !== (editingCustomer.address || '').trim() ||
                    editAgentId !== (editingCustomer.assignedAgent?._id || '') ||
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
                      className="bcp-btn bcp-btn-primary"
                      disabled={isSubmittingEdit || !hasChanges || editOtpPending}
                      title={
                        !hasChanges
                          ? 'No changes made'
                          : editOtpPending
                            ? 'Complete Email OTP verification to enable saving'
                            : undefined
                      }
                    >
                      {isSubmittingEdit ? 'Saving Master...' : 'Save Customer Changes'}
                    </button>
                  )
                })()}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: REALLOCATE CUSTOMER                                              */}
      {/* ========================================================================= */}
      {reallocatingCustomer && (
        <div className="bcp-modal-backdrop" onClick={() => setReallocatingCustomer(null)}>
          <div className="bcp-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="bcp-modal-header">
              <div className="bcp-modal-title-wrap">
                <span className="bcp-modal-tag">ROUTE MANAGEMENT</span>
                <h3>Reallocate Customer</h3>
              </div>
              <button
                type="button"
                className="bcp-close-btn"
                onClick={() => setReallocatingCustomer(null)}
                aria-label="Close dialog"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleSaveReallocate} className="bcp-modal-form">
              <div className="bcp-realloc-summary">
                <div className="bcp-realloc-row">
                  <span>Merchant:</span>
                  <strong>
                    {reallocatingCustomer.name} ({reallocatingCustomer.shopName || 'Retail'})
                  </strong>
                </div>
                <div className="bcp-realloc-row">
                  <span>Current Agent:</span>
                  <strong>{reallocatingCustomer.assignedAgent?.name || 'Unassigned'}</strong>
                </div>
              </div>

              <div className="bcp-form-group">
                <label htmlFor="realloc-agent">Destination Target Agent *</label>
                <select
                  id="realloc-agent"
                  required
                  className="bcp-form-select"
                  value={reallocateTargetAgentId}
                  onChange={(e) => setReallocateTargetAgentId(e.target.value)}
                >
                  <option value="">-- Choose New Route Agent --</option>
                  {agents
                    .filter((ag) => ag._id !== reallocatingCustomer.assignedAgent?._id)
                    .map((ag) => (
                      <option key={ag._id} value={ag._id}>
                        {ag.name} ({ag.agentCode})
                      </option>
                    ))}
                </select>
              </div>

              <div className="bcp-form-group">
                <label htmlFor="realloc-reason">Reallocation Reason / Audit Justification</label>
                <textarea
                  id="realloc-reason"
                  rows={2}
                  className="bcp-form-textarea"
                  placeholder="e.g. Route optimization, agent workload balance, or customer request..."
                  value={reallocateReason}
                  onChange={(e) => setReallocateReason(e.target.value)}
                />
              </div>

              <div className="bcp-modal-actions">
                <button
                  type="button"
                  className="bcp-btn bcp-btn-secondary"
                  disabled={isSubmittingRealloc}
                  onClick={() => setReallocatingCustomer(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="bcp-btn bcp-btn-primary" disabled={isSubmittingRealloc}>
                  {isSubmittingRealloc ? 'Reallocating...' : 'Confirm Reallocation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 4: DEACTIVATE / REACTIVATE                                          */}
      {/* ========================================================================= */}
      {statusTogglingCustomer && (
        <div className="bcp-modal-backdrop" onClick={() => setStatusTogglingCustomer(null)}>
          <div className="bcp-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="bcp-modal-header">
              <div className="bcp-modal-title-wrap">
                <span className="bcp-modal-tag">ACCOUNT STATUS</span>
                <h3>
                  {statusTogglingCustomer.status === 'A' ? 'Deactivate Customer Account' : 'Reactivate Customer Account'}
                </h3>
              </div>
              <button
                type="button"
                className="bcp-close-btn"
                onClick={() => setStatusTogglingCustomer(null)}
                aria-label="Close dialog"
              >
                &times;
              </button>
            </div>

            <div className="bcp-modal-body">
              {statusTogglingCustomer.status === 'A' ? (
                <>
                  <div className="bcp-alert-box bcp-alert-danger">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                      <line x1="12" y1="9" x2="12" y2="13" />
                      <line x1="12" y1="17" x2="12.01" y2="17" />
                    </svg>
                    <div>
                      <strong>Account Suspension Notice</strong>
                      <p>
                        Deactivating <strong>{statusTogglingCustomer.name}</strong> will instantly block all field agents
                        from performing deposits, withdrawals, or collections for this customer.
                      </p>
                    </div>
                  </div>

                  <div className="bcp-form-group" style={{ marginTop: '16px' }}>
                    <label htmlFor="deactivate-reason">Deactivation Reason *</label>
                    <textarea
                      id="deactivate-reason"
                      rows={3}
                      required
                      className="bcp-form-textarea"
                      placeholder="e.g. KYC non-compliance, merchant closed business, or requested by authorities..."
                      value={deactivationReasonInput}
                      onChange={(e) => setDeactivationReasonInput(e.target.value)}
                    />
                  </div>
                </>
              ) : (
                <div className="bcp-alert-box bcp-alert-info">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="16" x2="12" y2="12" />
                    <line x1="12" y1="8" x2="12.01" y2="8" />
                  </svg>
                  <div>
                    <strong>Reactivate Account</strong>
                    <p>
                      Reactivating <strong>{statusTogglingCustomer.name}</strong> will restore full transaction servicing
                      on the agent's route.
                    </p>
                  </div>
                </div>
              )}

              <div className="bcp-modal-actions">
                <button
                  type="button"
                  className="bcp-btn bcp-btn-secondary"
                  disabled={isSubmittingStatus}
                  onClick={() => setStatusTogglingCustomer(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={`bcp-btn ${statusTogglingCustomer.status === 'A' ? 'bcp-btn-danger' : 'bcp-btn-primary'}`}
                  disabled={isSubmittingStatus}
                  onClick={handleConfirmStatusToggle}
                >
                  {isSubmittingStatus
                    ? 'Updating...'
                    : statusTogglingCustomer.status === 'A'
                    ? 'Confirm Deactivation'
                    : 'Confirm Reactivation'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 5: CUSTOMER STATEMENT & THERMAL REPORT                              */}
      {/* ========================================================================= */}
      {reportingCustomer && (
        <div className="bcp-modal-backdrop" onClick={() => setReportingCustomer(null)}>
          <div className="bcp-modal-card bcp-modal-report" onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="bcp-modal-header no-print">
              <div className="bcp-modal-title-wrap">
                <span className="bcp-modal-tag">ACCOUNT LEDGER</span>
                <h3>Transaction Statement — {reportingCustomer.name}</h3>
                <span className="bcp-sub-text">
                  {reportingCustomer.shopName ? `${reportingCustomer.shopName} • ` : ''}
                  {reportingCustomer.accountNo}
                </span>
              </div>
              <button
                type="button"
                className="bcp-close-btn"
                onClick={() => setReportingCustomer(null)}
                aria-label="Close statement"
              >
                &times;
              </button>
            </div>

            {/* Range Selectors */}
            <div className="bcp-report-toolbar no-print">
              <div className="bcp-range-buttons">
                {['today', 'week', 'month', 'year', 'custom'].map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={`bcp-range-btn ${reportRange === r ? 'is-active' : ''}`}
                    onClick={() => handleChangeReportRange(r)}
                  >
                    {r === 'today'
                      ? 'Today'
                      : r === 'week'
                      ? 'This Week'
                      : r === 'month'
                      ? 'This Month'
                      : r === 'year'
                      ? 'This Year'
                      : 'Custom Date'}
                  </button>
                ))}
              </div>

              {/* Custom Date Pickers */}
              {reportRange === 'custom' && (
                <div className="bcp-custom-date-box">
                  <div className="bcp-date-input-group">
                    <label htmlFor="bcp-start-date">From:</label>
                    <input
                      id="bcp-start-date"
                      type="date"
                      className="bcp-date-input"
                      value={reportStartDate}
                      onChange={(e) => setReportStartDate(e.target.value)}
                    />
                  </div>
                  <div className="bcp-date-input-group">
                    <label htmlFor="bcp-end-date">To:</label>
                    <input
                      id="bcp-end-date"
                      type="date"
                      className="bcp-date-input"
                      value={reportEndDate}
                      onChange={(e) => setReportEndDate(e.target.value)}
                    />
                  </div>
                  <button type="button" className="bcp-btn bcp-btn-primary bcp-btn-sm" onClick={handleApplyCustomDate}>
                    Apply
                  </button>
                </div>
              )}
            </div>

            {/* Modal Body: Statement Screen View & Printable Slip */}
            <div className="bcp-report-body">
              {isLoadingReport ? (
                <div className="bcp-loading-state">
                  <div className="bcp-spinner" />
                  <span>Compiling ledger statement...</span>
                </div>
              ) : !reportData ? (
                <div className="bcp-empty-state">
                  <span>Unable to compile statement data.</span>
                </div>
              ) : (
                <>
                  {/* SCREEN VIEW (HIDDEN ON PRINT) */}
                  <div className="bcp-statement-screen-view no-print">
                    {/* Header Card */}
                    <div className="bcp-stmt-header-card">
                      <div className="bcp-stmt-bank-name">{reportData.bank?.name || 'Bank of Maharashtra'}</div>
                      <div className="bcp-stmt-period">{reportData.period?.label}</div>
                      <div className="bcp-stmt-agent">
                        Field Agent: {reportData.customer?.assignedAgent?.name || 'Route Agent'}
                      </div>
                    </div>

                    {/* Opening Balance Bar */}
                    <div className="bcp-stmt-opening-bar">
                      <span>Opening Balance (Start of Selected Period)</span>
                      <strong>{money(reportData.openingBalance)}</strong>
                    </div>

                    {/* Transactions Stream Table */}
                    <div className="bcp-stmt-tx-box">
                      <div className="bcp-stmt-tx-head">
                        <span>Date &amp; Receipt</span>
                        <span>Scheme / Mode</span>
                        <span style={{ textAlign: 'right' }}>Amount</span>
                        <span style={{ textAlign: 'right' }}>Running Balance</span>
                      </div>

                      {reportData.transactions?.length === 0 ? (
                        <div className="bcp-stmt-no-tx">No transactions recorded for {reportData.period?.label}.</div>
                      ) : (
                        <div className="bcp-stmt-tx-list">
                          {reportData.transactions.map((tx) => (
                            <div key={tx._id} className="bcp-stmt-tx-row">
                              <div className="bcp-tx-col-meta">
                                <span className="bcp-tx-time">
                                  {tx.date} {tx.time}
                                </span>
                                <span className="bcp-tx-receipt">#{tx.receiptNo}</span>
                              </div>
                              <div className="bcp-tx-col-scheme">
                                <span className="bcp-tx-scheme-name">{tx.scheme}</span>
                                <span className={`bcp-tx-badge ${tx.type === 'CR' ? 'is-cr' : 'is-dr'}`}>
                                  {tx.type} • {tx.mode}
                                </span>
                              </div>
                              <div className={`bcp-tx-col-amt ${tx.type === 'CR' ? 'text-emerald' : 'text-rust'}`}>
                                {tx.type === 'CR' ? '+' : '-'}
                                {money(tx.amount)}
                              </div>
                              <div className="bcp-tx-col-bal">{money(tx.runningBalance)}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Statement End Summary Breakdown */}
                    <div className="bcp-stmt-summary-card">
                      <div className="bcp-summary-header">Statement Financial Summary</div>
                      <div className="bcp-summary-grid">
                        <div className="bcp-summary-row">
                          <span className="bcp-summary-label">Cash Receipts</span>
                          <span className="bcp-summary-val text-emerald">
                            {money(reportData.summary?.receipts?.cash)}
                          </span>
                        </div>
                        <div className="bcp-summary-row">
                          <span className="bcp-summary-label">Transfer Receipts</span>
                          <span className="bcp-summary-val text-emerald">
                            {money(reportData.summary?.receipts?.transfer)}
                          </span>
                        </div>
                        <div className="bcp-summary-row bcp-summary-subtotal">
                          <span className="bcp-summary-label">Total Receipts (CR)</span>
                          <span className="bcp-summary-val text-emerald">
                            {money(reportData.summary?.receipts?.total)}
                          </span>
                        </div>

                        <div className="bcp-summary-row">
                          <span className="bcp-summary-label">Cash Payments</span>
                          <span className="bcp-summary-val text-rust">
                            {money(reportData.summary?.payments?.cash)}
                          </span>
                        </div>
                        <div className="bcp-summary-row">
                          <span className="bcp-summary-label">Transfer Payments</span>
                          <span className="bcp-summary-val text-rust">
                            {money(reportData.summary?.payments?.transfer)}
                          </span>
                        </div>
                        <div className="bcp-summary-row bcp-summary-subtotal">
                          <span className="bcp-summary-label">Total Payments (DR)</span>
                          <span className="bcp-summary-val text-rust">
                            {money(reportData.summary?.payments?.total)}
                          </span>
                        </div>

                        <div className="bcp-summary-row bcp-summary-highlight">
                          <span className="bcp-summary-label">Net Movement</span>
                          <span
                            className={`bcp-summary-val ${
                              (reportData.summary?.netDifference || 0) >= 0 ? 'text-emerald' : 'text-rust'
                            }`}
                          >
                            {money(reportData.summary?.netDifference)}
                          </span>
                        </div>
                        <div className="bcp-summary-row bcp-summary-highlight is-closing">
                          <span className="bcp-summary-label">Closing Passbook Balance</span>
                          <span className="bcp-summary-val text-emerald">
                            {money(reportData.summary?.closingBalance)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* ========================================================= */}
                  {/* 58MM THERMAL RECEIPT SLIP (ONLY VISIBLE ON PRINT)         */}
                  {/* ========================================================= */}
                  <div className="bcp-thermal-print-area">
                    <div className="bcp-thermal-slip">
                      <div className="bcp-th-center bcp-th-bold bcp-th-lg">{reportData.bank?.name || 'BANK'}</div>
                      <div className="bcp-th-center bcp-th-sm">CUSTOMER ACCOUNT STATEMENT</div>
                      <div className="bcp-th-center bcp-th-sm">{reportData.period?.label}</div>
                      <div className="bcp-th-divider" />

                      <div className="bcp-th-row">
                        <span>A/C No:</span>
                        <span className="bcp-th-bold">{reportData.customer?.accountNo}</span>
                      </div>
                      <div className="bcp-th-row">
                        <span>Customer:</span>
                        <span className="bcp-th-bold">{reportData.customer?.name}</span>
                      </div>
                      {reportData.customer?.shopName && (
                        <div className="bcp-th-row">
                          <span>Shop:</span>
                          <span>{reportData.customer?.shopName}</span>
                        </div>
                      )}
                      <div className="bcp-th-row">
                        <span>Agent:</span>
                        <span>{reportData.customer?.assignedAgent?.name || 'Field Agent'}</span>
                      </div>
                      <div className="bcp-th-divider" />

                      <div className="bcp-th-row bcp-th-bold">
                        <span>OPENING BAL:</span>
                        <span>{money(reportData.openingBalance)}</span>
                      </div>
                      <div className="bcp-th-divider" />

                      <div className="bcp-th-tx-header">
                        <span>DATE/RCPT</span>
                        <span>SCHEME</span>
                        <span style={{ textAlign: 'right' }}>AMT</span>
                      </div>
                      <div className="bcp-th-divider" />

                      {reportData.transactions?.map((tx) => (
                        <div key={tx._id} className="bcp-th-tx-row">
                          <div className="bcp-th-tx-line1">
                            <span>{tx.date} {tx.time}</span>
                            <span className="bcp-th-bold">
                              {tx.type === 'CR' ? '+' : '-'}{money(tx.amount)}
                            </span>
                          </div>
                          <div className="bcp-th-tx-line2">
                            <span>#{tx.receiptNo} • {tx.mode}</span>
                            <span>Bal: {money(tx.runningBalance)}</span>
                          </div>
                        </div>
                      ))}
                      <div className="bcp-th-divider" />

                      <div className="bcp-th-center bcp-th-bold">--- SUMMARY ---</div>
                      <div className="bcp-th-row">
                        <span>Cash Receipts:</span>
                        <span>{money(reportData.summary?.receipts?.cash)}</span>
                      </div>
                      <div className="bcp-th-row">
                        <span>Transfer Receipts:</span>
                        <span>{money(reportData.summary?.receipts?.transfer)}</span>
                      </div>
                      <div className="bcp-th-row bcp-th-bold">
                        <span>Total Receipts (CR):</span>
                        <span>{money(reportData.summary?.receipts?.total)}</span>
                      </div>
                      <div className="bcp-th-row">
                        <span>Cash Payments:</span>
                        <span>{money(reportData.summary?.payments?.cash)}</span>
                      </div>
                      <div className="bcp-th-row">
                        <span>Transfer Payments:</span>
                        <span>{money(reportData.summary?.payments?.transfer)}</span>
                      </div>
                      <div className="bcp-th-row bcp-th-bold">
                        <span>Total Payments (DR):</span>
                        <span>{money(reportData.summary?.payments?.total)}</span>
                      </div>
                      <div className="bcp-th-divider" />

                      <div className="bcp-th-row bcp-th-bold bcp-th-lg">
                        <span>CLOSING BALANCE:</span>
                        <span>{money(reportData.summary?.closingBalance)}</span>
                      </div>
                      <div className="bcp-th-divider" />

                      <div className="bcp-th-center bcp-th-sm">
                        Total Transactions: {reportData.summary?.totalTransactions || 0}
                      </div>
                      <div className="bcp-th-center bcp-th-sm">Printed on {formatDateTimeDDMMYYYY(new Date())}</div>
                      <div className="bcp-th-center bcp-th-bold">*** THANK YOU ***</div>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Modal Footer Actions */}
            <div className="bcp-modal-footer no-print">
              <button
                type="button"
                className="bcp-btn bcp-btn-secondary"
                onClick={handleCopySummary}
                disabled={!reportData}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
                <span>Copy Summary</span>
              </button>

              <button
                type="button"
                className="bcp-btn bcp-btn-whatsapp"
                onClick={handleShareWhatsApp}
                disabled={!reportData}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2z" />
                </svg>
                <span>Share WhatsApp</span>
              </button>

              <button
                type="button"
                className="bcp-btn bcp-btn-primary"
                onClick={handlePrintReport}
                disabled={!reportData}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="6 9 6 2 18 2 18 9" />
                  <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                  <rect x="6" y="14" width="12" height="8" />
                </svg>
                <span>Thermal Print (58mm)</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </BankShell>
  )
}
