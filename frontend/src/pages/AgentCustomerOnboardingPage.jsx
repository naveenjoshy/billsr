import { useState, useEffect, useCallback } from 'react'
import { QRCodeCanvas } from 'qrcode.react'
import { getAgentHome, onboardCustomer } from '../services/agentService'
import { useToast } from '../context/ToastContext'
import { encodeCustomerQr } from '../utils/qrPayload'
import { toStoredPhone, validatePhone } from '../utils/validators'
import PhoneInput from '../components/PhoneInput'
import EmailOtpVerify from '../components/EmailOtpVerify'
import { uploadPhoto, validateImageFile } from '../services/uploadService'
import './AgentCustomerOnboardingPage.css'
import '../styles/thermal-print.css'

import iconGpsPin from '../assets/onboard/3e701.svg'
import iconRefreshGps from '../assets/onboard/35ac1.svg'
import iconPrintPass from '../assets/onboard/9c3d3.svg'
import succPrinterIcon from '../assets/agent/succ-printer.svg'
import txShareWhatsappIcon from '../assets/agent/tx-share-whatsapp.svg'
import AgentBottomNav from '../components/AgentBottomNav'
import AgentHeader from '../components/AgentHeader'

export default function AgentCustomerOnboardingPage({
  user,
  onNavigateHome,
  onNavigateTransact,
  onNavigateCustomers,
  onNavigateRoutes,
  onNavigateLedger,
}) {
  const { toast } = useToast()

  // Form Fields State
  const [fullName, setFullName] = useState('')
  const [accountNo, setAccountNo] = useState('')
  const [routeId, setRouteId] = useState('')
  const [routes, setRoutes] = useState([])
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [emailVerificationToken, setEmailVerificationToken] = useState('')
  const [shopName, setShopName] = useState('')
  const [address, setAddress] = useState('')
  const [category, setCategory] = useState('Retail Daily Pigmy (MBS)')
  const [fieldErrors, setFieldErrors] = useState({})
  const [selectedSchemeIds, setSelectedSchemeIds] = useState([])
  const [schemeTargets, setSchemeTargets] = useState({})

  // Geo-location & System Metadata
  const [latitude, setLatitude] = useState(null)
  const [longitude, setLongitude] = useState(null)
  const [gpsLocked, setGpsLocked] = useState(false)
  const [systemCustId] = useState(() => `CUST-DEV-${Math.floor(1000 + Math.random() * 9000)}`)

  // Photos state
  // Preview URLs for display; *PhotoKey holds the stored S3 key sent on submit.
  const [ownerPhoto, setOwnerPhoto] = useState(null)
  const [shopPhoto, setShopPhoto] = useState(null)
  const [ownerPhotoKey, setOwnerPhotoKey] = useState(null)
  const [shopPhotoKey, setShopPhotoKey] = useState(null)
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false)

  // Backend Live Schemes
  const [schemes, setSchemes] = useState([])
  const [schemesLoading, setSchemesLoading] = useState(true)
  const [schemesError, setSchemesError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [onboardedCustomer, setOnboardedCustomer] = useState(null)

  const applySchemesResult = useCallback((res) => {
    const list = Array.isArray(res?.schemes) ? res.schemes : []
    setSchemes(list)
    setRoutes(Array.isArray(res?.routes) ? res.routes : [])
    if (list.length > 0) {
      setSelectedSchemeIds((prev) => (prev.length > 0 ? prev : [list[0]._id]))
      setSchemeTargets((prev) => {
        const next = { ...prev }
        list.forEach((s) => {
          if (next[s._id] === undefined) next[s._id] = ''
        })
        return next
      })
    }
  }, [])

  const loadSchemes = useCallback(async () => {
    setSchemesLoading(true)
    setSchemesError('')
    try {
      const res = await getAgentHome()
      applySchemesResult(res)
    } catch (err) {
      setSchemesError(err instanceof Error ? err.message : 'Unable to load bank schemes.')
    } finally {
      setSchemesLoading(false)
    }
  }, [applySchemesResult])

  useEffect(() => {
    let isMounted = true
    getAgentHome()
      .then((res) => {
        if (isMounted) applySchemesResult(res)
      })
      .catch((err) => {
        if (isMounted) {
          setSchemesError(err instanceof Error ? err.message : 'Unable to load bank schemes.')
        }
      })
      .finally(() => {
        if (isMounted) setSchemesLoading(false)
      })
    return () => {
      isMounted = false
    }
  }, [applySchemesResult])

  const handleSchemeTargetChange = (schemeId, val) => {
    setSchemeTargets((prev) => ({
      ...prev,
      [schemeId]: val,
    }))
  }

  const toggleScheme = (schemeId) => {
    setSelectedSchemeIds((prev) => {
      if (prev.includes(schemeId)) {
        if (prev.length === 1) {
          return prev
        }
        return prev.filter((id) => id !== schemeId)
      }
      return [...prev, schemeId]
    })
  }

  // Geolocation trigger
  const handleRefreshGps = () => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGpsLocked(false)
      toast.error('Geolocation is not supported on this device. Location cannot be captured.', 'GPS Unavailable')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude
        const lng = pos.coords.longitude
        setLatitude(lat)
        setLongitude(lng)
        setGpsLocked(true)
      },
      (err) => {
        setLatitude(null)
        setLongitude(null)
        setGpsLocked(false)
        toast.error(
          `Unable to read GPS${err?.message ? `: ${err.message}` : ''}. Enable location access and retry.`,
          'GPS Failed',
        )
      },
      { enableHighAccuracy: true, timeout: 10000 },
    )
  }

  // Photo change handlers
  const handlePhotoUpload = async (type, e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const error = validateImageFile(file)
    if (error) {
      toast.error(error, 'Invalid Image')
      return
    }
    const purpose = type === 'owner' ? 'customer_photo' : 'shop_photo'
    const previewUrl = URL.createObjectURL(file)
    setIsUploadingPhoto(true)
    try {
      const key = await uploadPhoto(purpose, file)
      if (type === 'owner') {
        setOwnerPhoto(previewUrl)
        setOwnerPhotoKey(key)
      } else {
        setShopPhoto(previewUrl)
        setShopPhotoKey(key)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Photo upload failed', 'Upload Error')
    } finally {
      setIsUploadingPhoto(false)
    }
  }

  // Submit and save to MongoDB
  const handleSubmit = async (e) => {
    if (e) e.preventDefault()
    const nextErrors = {}
    if (!fullName.trim()) nextErrors.fullName = 'Customer Name is required.'
    const phoneErr = validatePhone(phone, 'Contact Phone')
    if (phoneErr) nextErrors.phone = phoneErr
    if (!shopName.trim()) nextErrors.shopName = 'Business / Shop Name is required.'
    if (!address.trim()) nextErrors.address = 'Customer Address is required.'
    if (!/^[A-Za-z0-9-]{1,20}$/.test(accountNo.trim())) nextErrors.accountNo = 'Account Number is required (1-20 letters, digits or hyphens).'

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors)
      toast.error('Please fill in all mandatory fields (Name, Phone, Shop Name, Address).', 'Validation Error')
      return
    }
    setFieldErrors({})

    if (selectedSchemeIds.length === 0) {
      toast.error('Please select at least one scheme for the customer.', 'Validation Error')
      return
    }

    if (!hasValidTargets) {
      toast.error('Enter a valid monthly target for every selected scheme.', 'Validation Error')
      return
    }

    if (isUploadingPhoto) {
      toast.error('Please wait for the photo upload to finish.', 'Upload In Progress')
      return
    }

    setIsSubmitting(true)
    try {
      const res = await onboardCustomer({
        name: fullName,
        accountNo: accountNo.trim(),
        routeId: routeId || null,
        phone: toStoredPhone(phone),
        email: email.trim(),
        ...(email.trim() && emailVerificationToken && { emailVerificationToken }),
        shopName,
        address: address.trim(),
        category,
        schemeIds: selectedSchemeIds,
        schemeId: selectedSchemeIds[0],
        schemeTargets,
        monthlyTarget: totalMonthlyTarget,
        latitude,
        longitude,
        customerPhotoUrl: ownerPhotoKey,
        shopPhotoUrl: shopPhotoKey,
      })

      setOnboardedCustomer(res.customer)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Unable to onboard customer. Check connection.',
        'Onboarding Error',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  const hasValidTargets = selectedSchemeIds.every((id) => {
    const n = Number(schemeTargets[id])
    return schemeTargets[id] !== '' && schemeTargets[id] != null && Number.isFinite(n) && n > 0
  })
  const totalMonthlyTarget = hasValidTargets
    ? selectedSchemeIds.reduce((sum, id) => sum + Number(schemeTargets[id]), 0)
    : null
  const dailyEquivalent = totalMonthlyTarget === null ? null : (totalMonthlyTarget / 24).toFixed(0)

  const handlePrintCustomerQr = () => {
    window.print()
    }

  const handleShareCustomerWhatsapp = async () => {
    if (!onboardedCustomer) return
    const qrValue = encodeCustomerQr(onboardedCustomer._id)
    const cleanPhone = onboardedCustomer.phone
      ? String(onboardedCustomer.phone).replace(/[^0-9]/g, '')
      : ''
    const shareText =
      `*Welcome to ${user?.bankName || 'Billsr Daily Collection'}!*\n` +
      `*Shop:* ${onboardedCustomer.shopName || onboardedCustomer.name}\n` +
      `*Customer:* ${onboardedCustomer.name}\n` +
      `*Customer ID:* ${onboardedCustomer._id}\n` +
      `*Schemes:* ${onboardedCustomer.enrolledSchemes || 'Daily Collection'}\n` +
      `*Opening Slip:* #${onboardedCustomer.receiptNo || 'REC'}\n` +
      `*QR Pass Code:* ${qrValue}`

    const canvas = document.getElementById('onboard-qr-canvas')
    if (canvas && navigator.share && navigator.canShare) {
      try {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        if (blob) {
          const file = new File(
            [blob],
            `qr-pass-${String(onboardedCustomer._id).slice(-6)}.png`,
            { type: 'image/png' },
          )
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({
              files: [file],
              title: `${onboardedCustomer.shopName || onboardedCustomer.name} QR Pass`,
              text: shareText,
            })
            return
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') return
      }
    }

    const url = cleanPhone
      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(shareText)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(shareText)}`
    window.open(url, '_blank')
  }

  if (onboardedCustomer) {
    const qrValue = encodeCustomerQr(onboardedCustomer._id)
    return (
      <div className="onboard-shell">
        <div className="onboard-container">
          <AgentHeader
            title="Customer QR Pass"
            subtitle="Print thermal sticker or share on WhatsApp"
            onBack={() => (onNavigateHome ? onNavigateHome() : setOnboardedCustomer(null))}
          />

          <main className="onboard-main onboard-pass-main">
            <div className="onboard-pass-slip print-area" id="thermal-customer-qr-pass">
              <div className="onboard-pass-header">
                <strong>{user?.bankName || 'BILLSR COLLECTION PASS'}</strong>
                <span>CUSTOMER QR IDENTITY</span>
              </div>

              <div className="onboard-pass-qr-wrap">
                <QRCodeCanvas
                  id="onboard-qr-canvas"
                  value={qrValue}
                  size={176}
                  level="M"
                  includeMargin
                />
              </div>

              <div className="onboard-pass-details">
                <div className="onboard-pass-shop">
                  {onboardedCustomer.shopName || onboardedCustomer.name}
                </div>
                <div className="onboard-pass-row">
                  <span>Customer</span>
                  <strong>{onboardedCustomer.name}</strong>
                </div>
                <div className="onboard-pass-row">
                  <span>Phone</span>
                  <strong>{onboardedCustomer.phone || '—'}</strong>
                </div>
                <div className="onboard-pass-row">
                  <span>Pass ID</span>
                  <strong>{String(onboardedCustomer._id).slice(-8).toUpperCase()}</strong>
                </div>
                {onboardedCustomer.receiptNo && (
                  <div className="onboard-pass-row">
                    <span>Receipt</span>
                    <strong>#{onboardedCustomer.receiptNo}</strong>
                  </div>
                )}
                {onboardedCustomer.enrolledSchemes && (
                  <div className="onboard-pass-schemes">
                    Schemes: {onboardedCustomer.enrolledSchemes}
                  </div>
                )}
              </div>

              <div className="onboard-pass-footer">
                Scan this QR during daily collection
              </div>
            </div>

            <div className="onboard-pass-actions">
              <button
                type="button"
                className="onboard-pass-btn is-print"
                onClick={handlePrintCustomerQr}
              >
                <img src={succPrinterIcon} alt="" width="16" height="16" />
                <span>Print Thermal QR</span>
              </button>

              <button
                type="button"
                className="onboard-pass-btn is-whatsapp"
                onClick={handleShareCustomerWhatsapp}
              >
                <img src={txShareWhatsappIcon} alt="" width="16" height="16" />
                <span>Share WhatsApp</span>
              </button>
            </div>

            <button
              type="button"
              className="onboard-pass-done-btn"
              onClick={() => (onNavigateHome ? onNavigateHome() : setOnboardedCustomer(null))}
            >
              Done — Back to Agent Home
            </button>
          </main>

          <AgentBottomNav
            activeTab="onboard"
            onNavigateHome={onNavigateHome}
            onNavigateTransact={onNavigateTransact || onNavigateHome}
            onNavigateCustomers={onNavigateCustomers || onNavigateHome}
            onNavigateRoutes={onNavigateRoutes || onNavigateHome}
            onNavigateLedger={onNavigateLedger || onNavigateHome}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="onboard-shell" data-node-id="4:2542">
      <div className="onboard-container" data-node-id="4:2543">
        {/* Top Header */}
        <AgentHeader
          subtitle="Onboard Customer"
          user={user}
          onNavigateHome={onNavigateHome}
        />

        {/* Scrollable Form Body */}
        <main className="onboard-main">
          {/* 1. Unique Customer Identifier Live Banner */}
          <section className="onboard-id-banner" data-node-id="4:2567">
            <div className="onboard-id-left">
              <span className="onboard-id-label">SYSTEM CUST ID</span>
              <span className="onboard-id-code">{systemCustId}</span>
            </div>
          </section>

          {/* 3. Form Section: Personal & Business Info */}
          <section className="onboard-card" data-node-id="4:2579">
            <div className="onboard-section-head">
              <h2 className="onboard-section-title">Customer Details</h2>
            </div>

            <div className="onboard-field-group">
              {/* Full Name */}
              <div className="onboard-input-wrap">
                <label className="onboard-label" htmlFor="onboard-name">
                  Customer Name <span className="onboard-required-star" aria-hidden="true">*</span>
                </label>
                <div className={`onboard-input-box ${fieldErrors.fullName ? 'has-error' : ''}`}>
                  <input
                    id="onboard-name"
                    type="text"
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value)
                      if (fieldErrors.fullName) setFieldErrors((prev) => ({ ...prev, fullName: '' }))
                    }}
                    placeholder="Enter customer full name"
                    required
                    aria-required="true"
                    aria-invalid={Boolean(fieldErrors.fullName)}
                  />
                </div>
                {fieldErrors.fullName && <span className="onboard-field-error">{fieldErrors.fullName}</span>}
              </div>

              {/* Account Number (unique customer ID) */}
              <div className="onboard-input-wrap">
                <label className="onboard-label" htmlFor="onboard-account-no">
                  Account Number <span className="onboard-required-star" aria-hidden="true">*</span>
                </label>
                <div className={`onboard-input-box ${fieldErrors.accountNo ? 'has-error' : ''}`}>
                  <input
                    id="onboard-account-no"
                    type="text"
                    value={accountNo}
                    maxLength={20}
                    onChange={(e) => {
                      setAccountNo(e.target.value)
                      if (fieldErrors.accountNo) setFieldErrors((prev) => ({ ...prev, accountNo: '' }))
                    }}
                    placeholder="e.g. 1042 or ACC-1042"
                    required
                    aria-required="true"
                    aria-invalid={Boolean(fieldErrors.accountNo)}
                  />
                </div>
                {fieldErrors.accountNo && <span className="onboard-field-error">{fieldErrors.accountNo}</span>}
              </div>

              {/* Mobile Phone */}
              <div className="onboard-input-wrap">
                <label className="onboard-label" htmlFor="onboard-phone">
                  Contact Phone <span className="onboard-required-star" aria-hidden="true">*</span>
                </label>
                <div className={`onboard-input-box ${fieldErrors.phone ? 'has-error' : ''}`}>
                  <PhoneInput
                    value={phone}
                    onChange={(digits) => {
                      setPhone(digits)
                      if (fieldErrors.phone) setFieldErrors((prev) => ({ ...prev, phone: '' }))
                    }}
                    invalid={Boolean(fieldErrors.phone)}
                  />
                </div>
                {fieldErrors.phone && <span className="onboard-field-error">{fieldErrors.phone}</span>}
              </div>

              {/* Email Address */}
              <div className="onboard-input-wrap">
                <label className="onboard-label" htmlFor="onboard-email">
                  Email Address
                </label>
                <div className="onboard-input-box">
                  <input
                    id="onboard-email"
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value)
                      if (emailVerificationToken) setEmailVerificationToken('')
                    }}
                    placeholder="customer@example.com"
                  />
                </div>
                <EmailOtpVerify
                  email={email}
                  purpose="customer_onboard"
                  verificationToken={emailVerificationToken}
                  onVerified={setEmailVerificationToken}
                />
              </div>

              {/* Shop / Trade Name */}
              <div className="onboard-input-wrap">
                <label className="onboard-label" htmlFor="onboard-shop">
                  Business / Shop Name <span className="onboard-required-star" aria-hidden="true">*</span>
                </label>
                <div className={`onboard-input-box ${fieldErrors.shopName ? 'has-error' : ''}`}>
                  <input
                    id="onboard-shop"
                    type="text"
                    value={shopName}
                    onChange={(e) => {
                      setShopName(e.target.value)
                      if (fieldErrors.shopName) setFieldErrors((prev) => ({ ...prev, shopName: '' }))
                    }}
                    placeholder="Enter business or shop name"
                    required
                    aria-required="true"
                    aria-invalid={Boolean(fieldErrors.shopName)}
                  />
                </div>
                {fieldErrors.shopName && <span className="onboard-field-error">{fieldErrors.shopName}</span>}
              </div>

              {/* Customer / Shop Address */}
              <div className="onboard-input-wrap">
                <label className="onboard-label" htmlFor="onboard-address">
                  Address <span className="onboard-required-star" aria-hidden="true">*</span>
                </label>
                <div className={`onboard-input-box ${fieldErrors.address ? 'has-error' : ''}`}>
                  <input
                    id="onboard-address"
                    type="text"
                    value={address}
                    onChange={(e) => {
                      setAddress(e.target.value)
                      if (fieldErrors.address) setFieldErrors((prev) => ({ ...prev, address: '' }))
                    }}
                    placeholder="Enter street, locality, and city"
                    required
                    aria-required="true"
                    aria-invalid={Boolean(fieldErrors.address)}
                  />
                </div>
                {fieldErrors.address && <span className="onboard-field-error">{fieldErrors.address}</span>}
              </div>

              {/* Business Category */}
              <div className="onboard-input-wrap">
                <label className="onboard-label" htmlFor="onboard-category">
                  Business Category
                </label>
                <div className="onboard-input-box">
                  <select
                    id="onboard-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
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

              {/* Collection Route (optional; none saves the customer as Unassigned) */}
              <div className="onboard-input-wrap">
                <label className="onboard-label" htmlFor="onboard-route">
                  Collection Route
                </label>
                <div className="onboard-input-box">
                  <select id="onboard-route" value={routeId} onChange={(e) => setRouteId(e.target.value)}>
                    <option value="">Unassigned</option>
                    {routes.map((r) => (
                      <option key={r._id} value={r._id}>{r.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Scheme Profile Multi-Selector */}
              <div className="onboard-schemes-group">
                <div className="onboard-schemes-header">
                  <label className="onboard-label">
                    Enrolled Scheme(s) <span className="onboard-required-star" aria-hidden="true">*</span>
                  </label>
                  <span className="onboard-schemes-count">
                    {selectedSchemeIds.length} selected
                  </span>
                </div>

                {schemesLoading ? (
                  <div className="onboard-schemes-empty">Loading available schemes...</div>
                ) : schemesError ? (
                  <div className="onboard-schemes-empty is-error">
                    <span>{schemesError}</span>
                    <button type="button" className="onboard-schemes-retry" onClick={loadSchemes}>
                      Retry
                    </button>
                  </div>
                ) : schemes.length === 0 ? (
                  <div className="onboard-schemes-empty">
                    No schemes configured by the bank. Create atleast one scheme before onboarding customers
                  </div>
                ) : (
                  <div className="onboard-schemes-list">
                    {schemes.map((s) => {
                      const isSelected = selectedSchemeIds.includes(s._id)
                      const targetVal = schemeTargets[s._id] ?? ''
                      return (
                        <div
                          key={s._id}
                          className={`onboard-scheme-card ${isSelected ? 'is-selected' : ''}`}
                          onClick={() => toggleScheme(s._id)}
                          role="checkbox"
                          aria-checked={isSelected}
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === ' ' || e.key === 'Enter') {
                              e.preventDefault()
                              toggleScheme(s._id)
                            }
                          }}
                        >
                          <div className="onboard-scheme-top-row">
                            <div className="onboard-scheme-check-circle">
                              {isSelected ? '✓' : ''}
                            </div>
                            <div className="onboard-scheme-details">
                              <span className="onboard-scheme-title">{s.name}</span>
                            </div>
                            <span
                              className={`onboard-scheme-badge ${s.permittedOperation === 'S' ? 'is-dep-only' : 'is-all-ops'
                                }`}
                            >
                              {s.permittedOperation === 'S' ? 'Deposit Only' : 'Deposit & Withdraw'}
                            </span>
                          </div>

                          {/* Individual Scheme Monthly Target */}
                          {isSelected && (
                            <div
                              className="onboard-scheme-target-row"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <label htmlFor={`target-${s._id}`} className="onboard-scheme-target-label">
                                Individual Monthly Target:
                              </label>
                              <div className="onboard-scheme-target-input-wrap">
                                <span className="onboard-target-prefix">₹</span>
                                <input
                                  id={`target-${s._id}`}
                                  type="number"
                                  min="500"
                                  step="500"
                                  className="onboard-scheme-target-input"
                                  value={targetVal}
                                  onChange={(e) => handleSchemeTargetChange(s._id, e.target.value)}
                                  placeholder="Enter target"
                                />
                                <span className="onboard-target-suffix">/mo</span>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Monthly Collection Target Summary */}
              <div className="onboard-target-box">
                <div className="onboard-target-header">
                  <span className="onboard-label">Total Customer Monthly Target</span>
                  <span className="onboard-target-val">
                    {totalMonthlyTarget !== null ? `₹${totalMonthlyTarget.toLocaleString('en-IN')} / month` : 'Enter all scheme targets'}
                  </span>
                </div>

                <p className="onboard-daily-calc">
                  Daily deposit across {selectedSchemeIds.length} enrolled scheme(s):{' '}
                  <strong>{dailyEquivalent !== null ? `₹${dailyEquivalent} /-` : '—'}</strong> day across 24 Days.
                </p>
              </div>
            </div>
          </section>

          {/* 4. GPS Geo-Tagging Module */}
          <section className="onboard-card onboard-gps-card" data-node-id="4:2670">
            <div className="onboard-gps-head">
              <div className="onboard-gps-title-wrap">
                <div className="onboard-gps-icon-badge">
                  <img src={iconGpsPin} alt="" width="14" height="16" />
                </div>
                <div className="onboard-gps-text">
                  <h3>Shop Location</h3>
                </div>
              </div>
              <div className="onboard-locked-pill">
                <span className="onboard-locked-dot" />
                <span>{gpsLocked ? 'GPS Locked' : 'Searching'}</span>
              </div>
            </div>

            {/* Live Map Preview with Pinned Merchant */}
            <div className="onboard-map-preview">
              {latitude !== null && longitude !== null ? (
                <iframe
                  title="Shop GPS Location Preview"
                  className="onboard-map-frame"
                  src={`https://www.openstreetmap.org/export/embed.html?bbox=${longitude - 0.004},${latitude - 0.004},${longitude + 0.004},${latitude + 0.004}&layer=mapnik&marker=${latitude},${longitude}`}
                  loading="lazy"
                />
              ) : (
                <div className="onboard-map-empty">
                  <span>Tap &ldquo;Refresh GPS Coordinates&rdquo; to load live map preview</span>
                </div>
              )}
              <div className="onboard-floating-coords">
                <span>
                  {latitude !== null && longitude !== null
                    ? `📍 ${Math.abs(latitude).toFixed(4)}° ${latitude >= 0 ? 'N' : 'S'}, ${Math.abs(longitude).toFixed(4)}° ${longitude >= 0 ? 'E' : 'W'}`
                    : '📍 Location not captured'}
                </span>
              </div>
            </div>

            <button
              type="button"
              className="onboard-refresh-gps-btn"
              onClick={handleRefreshGps}
            >
              <img src={iconRefreshGps} alt="" width="16" height="16" />
              <span>Refresh GPS Coordinates</span>
            </button>
          </section>

          {/* 5. Verification Media Capture Module */}
          <section className="onboard-card" data-node-id="4:2743">
            <div className="onboard-section-head">
              <h2 className="onboard-section-title">Customer & Business Photos</h2>
            </div>

            <div className="onboard-media-grid">
              {/* Owner Portrait Capture */}
              <div className="onboard-media-slot">
                {ownerPhoto ? (
                  <img src={ownerPhoto} alt="Owner Portrait" className="onboard-media-img" />
                ) : (
                  <div className="onboard-media-placeholder">
                    <span className="onboard-media-plus" aria-hidden="true">+</span>
                    <span>Shop Owner Photo</span>
                  </div>
                )}
                <span className="onboard-media-caption">Shop Owner</span>
                <div className="onboard-media-actions">
                  <label className="onboard-media-btn">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/gif,image/webp"
                      style={{ display: 'none' }}
                      disabled={isUploadingPhoto}
                      onChange={(e) => handlePhotoUpload('owner', e)}
                    />
                    Upload File
                  </label>
                  <label className="onboard-media-btn is-camera">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/gif,image/webp"
                      capture="user"
                      style={{ display: 'none' }}
                      disabled={isUploadingPhoto}
                      onChange={(e) => handlePhotoUpload('owner', e)}
                    />
                    Camera
                  </label>
                </div>
              </div>

              {/* Shop Frontage Capture */}
              <div className="onboard-media-slot">
                {shopPhoto ? (
                  <img src={shopPhoto} alt="Shop Frontage" className="onboard-media-img" />
                ) : (
                  <div className="onboard-media-placeholder">
                    <span className="onboard-media-plus" aria-hidden="true">+</span>
                    <span>Shop Frontage Photo</span>
                  </div>
                )}
                <span className="onboard-media-caption">Shop Photo</span>
                <div className="onboard-media-actions">
                  <label className="onboard-media-btn">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/gif,image/webp"
                      style={{ display: 'none' }}
                      disabled={isUploadingPhoto}
                      onChange={(e) => handlePhotoUpload('shop', e)}
                    />
                    Upload File
                  </label>
                  <label className="onboard-media-btn is-camera">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/gif,image/webp"
                      capture="environment"
                      style={{ display: 'none' }}
                      disabled={isUploadingPhoto}
                      onChange={(e) => handlePhotoUpload('shop', e)}
                    />
                    Camera
                  </label>
                </div>
              </div>
            </div>
          </section>

          {/* 6. Bottom Action Button */}
          <button
            type="button"
            className="onboard-submit-btn"
            disabled={isSubmitting || (Boolean(email.trim()) && !emailVerificationToken)}
            title={
              Boolean(email.trim()) && !emailVerificationToken
                ? 'Complete Email OTP verification to enable saving'
                : undefined
            }
            onClick={handleSubmit}
            data-node-id="4:2799"
          >
            <img src={iconPrintPass} alt="" width="18" height="18" />
            <span>{isSubmitting ? 'Onboarding & Geo-Tagging...' : 'Add & Print Customer ID'}</span>
          </button>
        </main>

        {/* Fixed Bottom Navigation */}
        <AgentBottomNav
          activeTab="onboard"
          onNavigateHome={onNavigateHome}
          onNavigateTransact={onNavigateTransact || onNavigateHome}
          onNavigateCustomers={onNavigateCustomers || onNavigateHome}
          onNavigateRoutes={onNavigateRoutes || onNavigateHome}
          onNavigateLedger={onNavigateLedger || onNavigateHome}
        />
      </div>
    </div>
  )
}
