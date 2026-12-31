import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { getAgentHome, createAgentTransaction } from '../services/agentService'
import { useToast } from '../context/ToastContext'
import { usePersistedRouteId } from '../hooks/usePersistedRouteId'
import AgentTransactionConfirmationPage from './AgentTransactionConfirmationPage'
import QrScannerModal from '../components/QrScannerModal'
import { decodeCustomerQr } from '../utils/qrPayload'
import { googleMapsDirectionsUrl } from '../utils/maps'
import {
  enqueueOfflineTransaction,
  entrySaved,
  entryTxId,
  submitAfterOutbox,
} from '../utils/offlineCollections'
import './AgentTransactionPage.css'

// Agent Transaction Figma Assets
import scanQrIcon from '../assets/agent/scan-qr.svg'
import txMerchantStoreIcon from '../assets/agent/tx-merchant-store.svg'
import txDepositArrowIcon from '../assets/agent/tx-deposit-arrow.svg'
import txWithdrawArrowIcon from '../assets/agent/tx-withdraw-arrow.svg'
import txCashIcon from '../assets/agent/tx-cash-icon.svg'
import txTransferIcon from '../assets/agent/tx-transfer-icon.svg'
import txAmountIcon from '../assets/agent/tx-amount-icon.svg'
import txCollectPrintIcon from '../assets/agent/tx-collect-print.svg'
import AgentBottomNav from '../components/AgentBottomNav'
import AgentHeader from '../components/AgentHeader'
import { money, moneyShort } from '../utils/money'
import { Loader } from '../components/Loader'

const isCustomerApproved = (cust) =>
  Boolean(cust && cust.isApproved !== false && cust.status !== 'P')

export default function AgentTransactionPage({
  user,
  initialCustomerId,
  initialType = 'D',
  initialMode = 'C',
  onNavigateHome,
  onNavigateCustomers,
  onNavigateRoutes,
  onNavigateLedger,
  onTransactionSuccess,
}) {
  const { toast } = useToast()

  // Live Agent & Bank Data
  const [agentData, setAgentData] = useState(null)
  const [selectedRouteId, setSelectedRouteId] = usePersistedRouteId(user)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')

  // Customer Search State
  const [customerSearchQuery, setCustomerSearchQuery] = useState('')
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const searchContainerRef = useRef(null)

  // Transaction Selection State - Do not select customer by default unless explicitly passed
  const [selectedCustomerId, setSelectedCustomerId] = useState(initialCustomerId || '')
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false)
  const [selectedSchemeId, setSelectedSchemeId] = useState('')
  const [transactType, setTransactType] = useState(initialType || 'D') // 'D' = Deposit, 'W' = Withdraw
  const [transactMode, setTransactMode] = useState(initialMode || 'C') // 'C' = Cash, 'T' = Transfer
  const [amount, setAmount] = useState('')

  // Submission & Confirmation State
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [completedTx, setCompletedTx] = useState(null)

  // Load Live Data
  useEffect(() => {
    let isMounted = true
    getAgentHome()
      .then((res) => {
        if (!isMounted) return
        setAgentData(res)

        // Select initial customer ONLY IF initialCustomerId was explicitly provided
        const custs = res.customers || []
        if (custs.length > 0 && initialCustomerId) {
          const match = custs.find((c) => c._id === initialCustomerId)
          if (match) {
            if (!isCustomerApproved(match)) {
              setSelectedCustomerId('')
              toast.error(
                `Customer "${match.name}" is pending bank approval. Transactions are permitted once approved.`,
                'Pending Approval',
              )
            } else {
              setSelectedCustomerId(match._id)
              if (match.enrolledSchemes && match.enrolledSchemes.length > 0) {
                setSelectedSchemeId(match.enrolledSchemes[0].schemeId || match.enrolledSchemes[0]._id)
              } else if (match.schemeId) {
                setSelectedSchemeId(match.schemeId)
              } else if (res.schemes?.length > 0) {
                setSelectedSchemeId(res.schemes[0]._id)
              }
            }
          } else {
            setSelectedCustomerId('')
            toast.error(
              'Scanned customer was not found in your assigned route.',
              'Customer Not Found',
            )
          }
        }
      })
      .catch((err) => {
        if (!isMounted) return
        setError(err instanceof Error ? err.message : 'Unable to connect to live agent feed.')
      })
      .finally(() => {
        if (isMounted) setIsLoading(false)
      })

    return () => {
      isMounted = false
    }
  }, [initialCustomerId, toast])

  // Close search dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target)) {
        setIsSearchOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('touchstart', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('touchstart', handleClickOutside)
    }
  }, [])

  // Filtered customers for search query (by name or shopName or account/phone), sorted alphabetically
  const searchResults = useMemo(() => {
    if (!agentData?.customers) return []
    const q = customerSearchQuery.trim().toLowerCase()
    const list = !q
      ? agentData.customers
      : agentData.customers.filter((c) => {
        const name = (c.name || '').toLowerCase()
        const shop = (c.shopName || '').toLowerCase()
        const phone = (c.phone || '').toLowerCase()
        const acct = (c.accountNo || '').toLowerCase()
        return name.includes(q) || shop.includes(q) || phone.includes(q) || acct.includes(q)
      })
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))
  }, [agentData, customerSearchQuery])

  const routes = agentData?.routes || []
  const activeRoute = routes.find((r) => r._id === selectedRouteId) || routes[0] || null

  // Customers of the selected route, in the collection order the agent set
  const routeCustomers = useMemo(() => {
    if (!agentData?.customers || !activeRoute) return []
    const byId = new Map(agentData.customers.map((c) => [String(c._id), c]))
    return activeRoute.customerIds.map((id) => byId.get(id)).filter(Boolean)
  }, [agentData, activeRoute])

  // Keeps the pending list right without a reload: a customer collected just now leaves it straight away.
  const markCollectedToday = (customerId, statusCode) =>
    setAgentData((prev) => (prev ? { ...prev, todayTransactions: [{ customerId, statusCode }, ...(prev.todayTransactions || [])] } : prev))

  // Route customers who have NOT made a transaction today, in route order
  const pendingTodayCustomers = useMemo(() => {
    const paidTodayIds = new Set(
      (agentData?.todayTransactions || [])
        .filter((t) => t.statusCode !== 'C' && !t.earlierDay)
        .map((t) => String(t.customerId || '')),
    )
    return routeCustomers.filter((c) => !paidTodayIds.has(String(c._id)))
  }, [agentData, routeCustomers])

  // Active Customer Object
  const currentCustomer = useMemo(() => {
    if (!agentData?.customers || !selectedCustomerId) return null
    return agentData.customers.find((c) => c._id === selectedCustomerId) || null
  }, [agentData, selectedCustomerId])

  // Available Schemes for this Customer only
  const availableCustomerSchemes = useMemo(() => {
    if (!currentCustomer) return []
    if (currentCustomer.enrolledSchemes && currentCustomer.enrolledSchemes.length > 0) {
      return currentCustomer.enrolledSchemes
    }
    if (currentCustomer.schemeId && agentData?.schemes) {
      const matched = agentData.schemes.filter((s) => s._id === currentCustomer.schemeId)
      if (matched.length > 0) return matched
    }
    return agentData?.schemes || []
  }, [currentCustomer, agentData])

  // Active Scheme Object
  const currentScheme = useMemo(() => {
    if (!currentCustomer || availableCustomerSchemes.length === 0) return null
    if (selectedSchemeId) {
      const found = availableCustomerSchemes.find(
        (s) => (s.schemeId || s._id) === selectedSchemeId,
      )
      if (found) return found
    }
    return availableCustomerSchemes[0] || null
  }, [currentCustomer, availableCustomerSchemes, selectedSchemeId])

  // Select a customer from search results
  const handleSelectCustomer = useCallback(
    (cust) => {
      if (!cust) return
      if (!isCustomerApproved(cust)) {
        toast.error(
          `Customer "${cust.name}" is pending bank approval. Transactions are permitted once approved.`,
          'Pending Approval',
        )
        return
      }
      setSelectedCustomerId(cust._id)
      setCompletedTx(null)
      setIsSearchOpen(false)
      setCustomerSearchQuery('')

      if (cust.enrolledSchemes && cust.enrolledSchemes.length > 0) {
        setSelectedSchemeId(cust.enrolledSchemes[0].schemeId || cust.enrolledSchemes[0]._id)
      } else if (cust.schemeId) {
        setSelectedSchemeId(cust.schemeId)
      } else if (agentData?.schemes?.length > 0) {
        setSelectedSchemeId(agentData.schemes[0]._id)
      }
    },
    [agentData, toast],
  )

  const handleQrScanSuccess = useCallback(
    (rawText) => {
      const trimmed = String(rawText || '').trim()
      const customerId = decodeCustomerQr(trimmed)
      const match = customerId
        ? agentData?.customers?.find((c) => c._id === customerId)
        : agentData?.customers?.find(
            (c) => String(c.accountNo || '').trim().toLowerCase() === trimmed.toLowerCase(),
          )
      if (!match) {
        toast.error(
          customerId
            ? 'Scanned customer was not found in your assigned route.'
            : 'No customer found for that QR code or Account Number.',
          'Customer Not Found',
        )
        return
      }
      if (!isCustomerApproved(match)) {
        toast.error(
          `Customer "${match.name}" is pending bank approval. Transactions are permitted once approved.`,
          'Pending Approval',
        )
        return
      }
      setIsQrScannerOpen(false)
      handleSelectCustomer(match)
    },
    [agentData, handleSelectCustomer, toast],
  )

  // Handle Amount Input Change
  const handleAmountChange = (newVal) => {
    setAmount(newVal)
    setCompletedTx(null)
  }

  // Calculation of Live & Projected Balance
  const currentLedgerBalance = currentCustomer
    ? (currentScheme?.balance ?? (currentCustomer?.balance ?? 0))
    : 0
  const parsedAmount = parseFloat(amount) || 0

  // Permitted Operation check: scheme permittedOperation === 'A' allows withdrawals, 'S' is Deposit Only
  const isWithdrawalEnabled = useMemo(() => {
    if (currentScheme?.permittedOperation) {
      return currentScheme.permittedOperation === 'A'
    }
    if (currentCustomer?.permittedOperation) {
      return currentCustomer.permittedOperation === 'A'
    }
    return true
  }, [currentScheme, currentCustomer])

  // Derive effective transaction type: if scheme does not permit withdrawal, force 'D'
  const effectiveTransactType = !isWithdrawalEnabled && transactType === 'W' ? 'D' : transactType
  const isDeposit = effectiveTransactType === 'D'
  const isInsufficientBalance = Boolean(currentCustomer) && !isDeposit && parsedAmount > currentLedgerBalance

  // Keyboard shortcut listener for D, W, C, T
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return
      const k = e.key?.toLowerCase()
      if (k === 'd') {
        setTransactType('D')
        setCompletedTx(null)
      } else if (k === 'w') {
        if (!isWithdrawalEnabled) return
        setTransactType('W')
        setCompletedTx(null)
      } else if (k === 'c') {
        setTransactMode('C')
        setCompletedTx(null)
      } else if (k === 't') {
        setTransactMode('T')
        setCompletedTx(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isWithdrawalEnabled])

  const projectedBalance = isDeposit
    ? currentLedgerBalance + parsedAmount
    : Math.max(currentLedgerBalance - parsedAmount, 0)

  // Target metrics - Recalculates whenever active customer or scheme changes
  const { monthlyTarget, collectedMonth, targetPct } = useMemo(() => {
    const target = Number(currentScheme ? (currentScheme.monthlyTarget ?? 0) : (currentCustomer?.monthlyTarget ?? 0)) || 0
    const collected = Number(currentScheme ? (currentScheme.collectedMonth ?? 0) : (currentCustomer?.collectedMonth ?? 0)) || 0
    const pct = target > 0 ? Math.min(Math.round((collected / target) * 100), 100) : 0
    return { monthlyTarget: target, collectedMonth: collected, targetPct: pct }
  }, [currentCustomer, currentScheme])

  // Submit Transaction
  const handleCollectAndPrint = async (e) => {
    if (e) e.preventDefault()
    if (!selectedCustomerId || !currentCustomer) {
      toast.error('Please select a customer to transact.', 'No Customer Selected')
      setIsSearchOpen(true)
      return
    }
    if (!parsedAmount || parsedAmount <= 0) {
      toast.error('Please enter a valid transaction amount.', 'Invalid Amount')
      return
    }

    if (!isDeposit && !isWithdrawalEnabled) {
      toast.error(
        `Withdrawals are not permitted for scheme '${currentScheme?.name || 'this scheme'}' (Deposit Only).`,
        'Operation Not Permitted',
      )
      return
    }

    if (!isDeposit && parsedAmount > currentLedgerBalance) {
      toast.error(
        `Withdrawal amount (${money(parsedAmount)}) exceeds available balance (${money(currentLedgerBalance)}).`,
        'Insufficient Balance',
      )
      return
    }

    setIsSubmitting(true)
    const txPayload = {
      customerId: selectedCustomerId,
      schemeId: selectedSchemeId || currentCustomer?.schemeId || undefined,
      amount: parsedAmount,
      type: effectiveTransactType,
      mode: transactMode,
    }
    txPayload.clientTxId = entryTxId(txPayload)

    const saveOfflineFallback = async (cause) => {
      const offlineTime = new Date().toISOString()
      const queued = await enqueueOfflineTransaction(
        user,
        { ...txPayload, transactTime: offlineTime },
        {
          customerName: currentCustomer.name,
          shopName: currentCustomer.shopName || '',
          accountNo: currentCustomer.accountNo || '',
          phone: currentCustomer.phone || '',
          schemeName: currentScheme?.name || currentCustomer.schemeName || 'Standard Scheme',
          receiptConfig: currentScheme?.receiptConfig || null,
        },
      )
      entrySaved(txPayload)
      const nextBal = isDeposit
        ? currentLedgerBalance + parsedAmount
        : Math.max(currentLedgerBalance - parsedAmount, 0)
      const offlineTx = {
        _id: `offline-${queued.clientTxId}`,
        receiptNo: `OFFLINE-${queued.clientTxId.slice(0, 8).toUpperCase()}`,
        agentPhone: agentData?.agent?.phone || '',
        bankPhone: agentData?.agent?.bankPhone || '',
        clientTxId: queued.clientTxId,
        customer: currentCustomer.name || currentCustomer.shopName || null,
        shopName: currentCustomer.shopName || '',
        accountNo: currentCustomer.accountNo ?? null,
        phone: currentCustomer.phone || '',
        scheme: currentScheme?.name || currentCustomer.schemeName || null,
        receiptConfig: currentScheme?.receiptConfig || null,
        amount: parsedAmount,
        type: effectiveTransactType,
        mode: transactMode,
        openingBalance: currentLedgerBalance,
        newBalance: nextBal,
        status: 'Q',
        at: offlineTime,
        transactTime: offlineTime,
        transactionTime: offlineTime,
        isOfflinePending: true,
      }
      setCompletedTx(offlineTx)
      markCollectedToday(String(selectedCustomerId), 'Q')
      if (agentData?.customers) {
        setAgentData((prev) => {
          if (!prev?.customers) return prev
          return {
            ...prev,
            customers: prev.customers.map((c) => {
              if (c._id !== selectedCustomerId) return c
              const activeSchemeId = currentScheme?.schemeId || currentScheme?._id
              return {
                ...c,
                balance: nextBal,
                enrolledSchemes: c.enrolledSchemes?.map((s) =>
                  (s.schemeId || s._id) === activeSchemeId
                    ? {
                        ...s,
                        balance: nextBal,
                        collectedMonth: isDeposit ? (s.collectedMonth ?? 0) + parsedAmount : (s.collectedMonth ?? 0),
                      }
                    : s,
                ),
              }
            }),
          }
        })
      }
      // A server error on an older entry is not a network problem, so say what is really holding this one.
      const stuck = cause?.waiting && cause.reason && cause.reason !== 'Server unreachable'
      toast.warning(
        cause?.status === 401
          ? 'Your sign-in ended. Collection saved on this phone and will upload after you sign in.'
          : stuck
          ? `${cause.waiting} earlier collection(s) are still waiting to upload (${cause.reason}). This one is saved and will upload after them.`
          : 'No network connection. Collection saved offline and will sync automatically when back online.',
        'Saved Offline',
      )
    }

    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await saveOfflineFallback()
        return
      }
      const res = await submitAfterOutbox(user, txPayload, createAgentTransaction)
      entrySaved(txPayload)

      const tx = res.transaction
      setCompletedTx(tx)
      markCollectedToday(String(selectedCustomerId), 'A')

      // Update current customer's balance locally for immediate feedback
      if (agentData?.customers) {
        setAgentData((prev) => {
          if (!prev?.customers) return prev
          return {
            ...prev,
            customers: prev.customers.map((c) => {
              if (c._id !== selectedCustomerId) return c
              const activeSchemeId = currentScheme?.schemeId || currentScheme?._id
              return {
                ...c,
                // The customer's own `balance` is the first scheme's.
                ...((!c.enrolledSchemes?.length || (c.enrolledSchemes[0].schemeId || c.enrolledSchemes[0]._id) === activeSchemeId) && { balance: tx.newBalance }),
                enrolledSchemes: c.enrolledSchemes?.map((s) =>
                  (s.schemeId || s._id) === activeSchemeId
                    ? {
                      ...s,
                      balance: tx.newBalance,
                      collectedMonth: isDeposit ? (s.collectedMonth ?? 0) + parsedAmount : (s.collectedMonth ?? 0),
                    }
                    : s,
                ),
              }
            }),
          }
        })
      }

      if (onTransactionSuccess) {
        onTransactionSuccess(tx)
      }
    } catch (err) {
      // An ended sign-in (401) must not lose the entry either.
      if (err instanceof Error && (err.message === 'Server unreachable' || err.status === 401)) {
        try {
          await saveOfflineFallback(err)
          return
        } catch {
          // Fall through to error toast if IndexedDB also fails
        }
      }
      toast.error(
        err instanceof Error ? err.message : 'Transaction submission failed.',
        'Transaction Error',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  if (completedTx) {
    return (
      <AgentTransactionConfirmationPage
        transaction={completedTx}
        customer={currentCustomer}
        scheme={currentScheme}
        agent={agentData?.agent}
        user={user}
        onNavigateHome={onNavigateHome}
        onNavigateCustomers={onNavigateCustomers || onNavigateHome}
        onNavigateRoutes={onNavigateRoutes}
        onNavigateLedger={onNavigateLedger || onNavigateHome}
        onNewTransaction={() => {
          setCompletedTx(null)
          setSelectedCustomerId('')
          setCustomerSearchQuery('')
          setAmount('')
        }}
      />
    )
  }

  return (
    <div className="agent-tx-shell" data-node-id="4:4856">
      <div className="agent-tx-container">
        {/* Top Header */}
        <AgentHeader
          subtitle="Transact & Receipt"
          user={user}
          agent={agentData?.agent}
          onNavigateHome={onNavigateHome}
        />

        {/* Scrollable Content Body */}
        <main className="agent-tx-main">
          {error && (
            <div className="agent-tx-error-banner" role="alert">
              {error}
            </div>
          )}

          {isLoading ? (
            <div className="agent-tx-loading">
              <Loader />
            </div>
          ) : (
            <>
              {/* Customer Search Bar + QR Scan Button */}
              <section className="agent-tx-search-section" ref={searchContainerRef}>
                <div className="agent-tx-search-bar-row">
                  <div className="agent-tx-search-input-wrap">
                    <svg
                      className="agent-tx-search-icon"
                      width="17"
                      height="17"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <circle cx="11" cy="11" r="8" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                    <input
                      type="text"
                      className="agent-tx-search-input"
                      placeholder="Search Customer name or shop name..."
                      value={customerSearchQuery}
                      onChange={(e) => {
                        setCustomerSearchQuery(e.target.value)
                        setIsSearchOpen(true)
                      }}
                      onFocus={() => setIsSearchOpen(true)}
                      aria-label="Search customer or shop name"
                    />
                    {customerSearchQuery && (
                      <button
                        type="button"
                        className="agent-tx-search-clear-btn"
                        onClick={() => {
                          setCustomerSearchQuery('')
                        }}
                        title="Clear search"
                        aria-label="Clear search"
                      >
                        ✕
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    className="agent-tx-scan-qr-btn"
                    onClick={() => setIsQrScannerOpen(true)}
                    disabled={!agentData?.customers?.length}
                    title="Scan customer QR code"
                    aria-label="Scan customer QR code"
                  >
                    <img src={scanQrIcon} alt="" width="18" height="18" />
                    <span>Scan QR</span>
                  </button>
                </div>

                {/* Search Results Dropdown */}
                {isSearchOpen && (
                  <div className="agent-tx-search-dropdown" role="listbox">
                    <div className="agent-tx-search-dropdown-header">
                      <span className="search-dropdown-title">
                        {customerSearchQuery
                          ? `Results for "${customerSearchQuery}" (${searchResults.length})`
                          : `Enrolled Customers (${searchResults.length})`}
                      </span>
                      <button
                        type="button"
                        className="agent-tx-search-close-btn"
                        onClick={() => setIsSearchOpen(false)}
                      >
                        Done
                      </button>
                    </div>

                    {searchResults.length === 0 ? (
                      <div className="agent-tx-search-empty">
                        <p>No customer found matching &quot;{customerSearchQuery}&quot;</p>
                        <span className="agent-tx-search-empty-sub">
                          Check spelling...
                        </span>
                      </div>
                    ) : (
                      <div className="agent-tx-search-list">
                        {searchResults.map((cust) => {
                          const isSelected = cust._id === selectedCustomerId
                          const approved = isCustomerApproved(cust)
                          const initial = (cust.name || 'C').charAt(0).toUpperCase()
                          return (
                            <div
                              key={cust._id}
                              className={`agent-tx-search-item ${isSelected ? 'is-selected' : ''} ${!approved ? 'is-pending-approval' : ''}`}
                              onClick={() => handleSelectCustomer(cust)}
                              role="option"
                              aria-selected={isSelected}
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  handleSelectCustomer(cust)
                                }
                              }}
                            >
                              <div className="agent-tx-item-avatar">{initial}</div>
                              <div className="agent-tx-item-info">
                                <div className="agent-tx-item-name-row">
                                  <strong className="agent-tx-item-name">{cust.name}</strong>
                                  {!approved && (
                                    <span className="agent-tx-pending-badge">Pending Approval</span>
                                  )}
                                  {isSelected && (
                                    <span className="agent-tx-item-selected-tag">Selected</span>
                                  )}
                                </div>
                                {cust.shopName && (
                                  <div className="agent-tx-item-shop">🏪 {cust.shopName}</div>
                                )}
                                <div className="agent-tx-item-meta">
                                  <span>{cust.accountNo || 'No A/C'}</span>
                                  {cust.phone && <span> • 📞 {cust.phone}</span>}
                                </div>
                              </div>
                              <div className="agent-tx-item-balance-col">
                                <span className="agent-tx-item-bal-label">Ledger Bal</span>
                                <span className="agent-tx-item-bal-val">{money(cust.balance)}</span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* 1. Merchant Header Card or No-Customer Prompt Card */}
              {currentCustomer ? (
                <section className="agent-tx-card merchant-card" data-node-id="4:4876">
                  <div className="merchant-card-row">
                    <div className="merchant-left">
                      <div className="merchant-icon-wrap" data-node-id="4:4878">
                        <img src={txMerchantStoreIcon} alt="" width="22" height="22" />
                      </div>
                      <div className="merchant-info" data-node-id="4:4884">
                        <div className="merchant-name-label">
                          {currentCustomer.name}
                          {currentCustomer.shopName ? ` • ${currentCustomer.shopName}` : ''}
                        </div>
                        <div className="merchant-acct-row">
                          <span className="merchant-acct-id" data-node-id="4:4888">
                            {currentCustomer.accountNo || '#N/A'}
                          </span>
                          {currentCustomer.phone && (
                            <span className="merchant-phone"> • {currentCustomer.phone}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="merchant-balance-wrap" data-node-id="4:4889">
                      <span className="merchant-bal-label" data-node-id="4:4890">BALANCE</span>
                      <span className="merchant-bal-amount" data-node-id="4:4891">
                        {money(currentLedgerBalance)}
                      </span>
                    </div>
                  </div>

                  {(currentCustomer.phone || googleMapsDirectionsUrl(currentCustomer.location)) && (
                    <div className="merchant-quick-actions">
                      {currentCustomer.phone && (
                        <a
                          className="merchant-action-pill"
                          href={`tel:${currentCustomer.phone}`}
                        >
                          📞 Call
                        </a>
                      )}
                      {googleMapsDirectionsUrl(currentCustomer.location) && (
                        <a
                          className="merchant-action-pill"
                          href={googleMapsDirectionsUrl(currentCustomer.location)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          🧭 Directions
                        </a>
                      )}
                    </div>
                  )}

                  <div className="merchant-sub-bar" data-node-id="4:4892">
                    <div className="merchant-scheme-info">
                      <span className="merchant-dot" />
                      <span className="merchant-scheme-name">
                        {currentScheme?.name || currentCustomer.schemeName || 'Standard Scheme'}
                      </span>
                      {!isWithdrawalEnabled && (
                        <span className="scheme-deposit-only-tag" title="Withdrawals are disabled for this scheme">
                          Deposit Only
                        </span>
                      )}
                    </div>
                    {availableCustomerSchemes?.length > 1 && (
                      <div className="merchant-scheme-select-wrap">
                        <select
                          className="merchant-scheme-select"
                          value={selectedSchemeId || (currentScheme?.schemeId || currentScheme?._id)}
                          onChange={(e) => {
                            setSelectedSchemeId(e.target.value)
                            setCompletedTx(null)
                          }}
                          disabled={isSubmitting}
                          aria-label="Change Scheme"
                        >
                          {availableCustomerSchemes.map((s) => (
                            <option key={s._id || s.schemeId} value={s.schemeId || s._id}>
                              {s.name || s.schemeName}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </section>
              ) : (
                <>
                  <section className="agent-tx-card no-customer-card">
                    <div className="no-customer-top">
                      <div className="no-customer-icon-wrap">
                        <img src={txMerchantStoreIcon} alt="" width="30" height="30" />
                      </div>
                      <div className="no-customer-text">
                        <h3 className="no-customer-title">Select a  Customer</h3>
                        <p className="no-customer-desc">
                          Search above, scan a customer QR code, or pick from list of Costomers not made collection today.
                        </p>
                      </div>
                    </div>
                  </section>

                  <section className="agent-tx-pending-section">
                    <div className="agent-tx-pending-header">
                      <h3 className="agent-tx-pending-title">Pending Today</h3>
                      <span className="agent-tx-pending-count">
                        {pendingTodayCustomers.length} remaining
                      </span>
                    </div>

                    {routes.length > 0 && (
                      <label className="agent-tx-route-select-row">
                        <span>Route</span>
                        <select
                          value={activeRoute?._id || ''}
                          onChange={(e) => setSelectedRouteId(e.target.value)}
                          aria-label="Select collection route"
                        >
                          {routes.map((r) => (
                            <option key={r._id} value={r._id}>{r.name}</option>
                          ))}
                        </select>
                      </label>
                    )}

                    {routes.length === 0 ? (
                      <div className="agent-tx-pending-empty">
                        No routes yet. Create one from the Routes tab.
                      </div>
                    ) : pendingTodayCustomers.length === 0 ? (
                      <div className="agent-tx-pending-empty">
                        {routeCustomers.length === 0
                          ? 'No customers on this route yet. Add them from the Routes tab.'
                          : 'All customers on this route have a transaction recorded today.'}
                      </div>
                    ) : (
                      <div className="agent-tx-pending-list">
                        {pendingTodayCustomers.map((cust) => {
                          const initial = (cust.name || 'C').charAt(0).toUpperCase()
                          const approved = isCustomerApproved(cust)
                          return (
                            <button
                              key={cust._id}
                              type="button"
                              className={`agent-tx-pending-item ${!approved ? 'is-pending-approval' : ''}`}
                              onClick={() => handleSelectCustomer(cust)}
                            >
                              <div className="agent-tx-item-avatar">{initial}</div>
                              <div className="agent-tx-pending-info">
                                <strong className="agent-tx-pending-name">{cust.name}</strong>
                                <span className="agent-tx-pending-shop">
                                  {cust.shopName || cust.accountNo || 'Individual Account'}
                                </span>
                              </div>
                              {!approved && (
                                <span className="agent-tx-pending-badge">Pending Approval</span>
                              )}
                              <span className="agent-tx-pending-chevron" aria-hidden="true">›</span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </section>
                </>
              )}

              {/* 2–5. Transaction Controls & Details - Only shown after a customer is selected */}
              {currentCustomer && (
                <>
                  {/* 2. Dual Mode Switchers: Deposit vs Withdraw & Cash vs Transfer (Figma Node 4:4903) */}
                  <section className="agent-tx-switchers-row" data-node-id="4:4903">
                    {/* Transaction Type Switcher */}
                    <div className="agent-tx-toggle-group" role="group" aria-label="Transaction Type Switcher">
                      <button
                        type="button"
                        className={`agent-tx-toggle-btn ${effectiveTransactType === 'D' ? 'active-deposit' : 'inactive-type'}`}
                        onClick={() => {
                          setTransactType('D')
                          setCompletedTx(null)
                        }}
                        disabled={isSubmitting}
                        data-node-id="4:4904"
                      >
                        <img src={txDepositArrowIcon} alt="" width="14" height="14" />
                        <span>Deposit</span>
                      </button>
                      <button
                        type="button"
                        className={`agent-tx-toggle-btn ${!isWithdrawalEnabled
                          ? 'disabled-withdraw'
                          : effectiveTransactType === 'W'
                            ? 'active-withdraw'
                            : 'inactive-type'
                          }`}
                        onClick={() => {
                          if (!isWithdrawalEnabled) return
                          setTransactType('W')
                          setCompletedTx(null)
                        }}
                        disabled={isSubmitting || !isWithdrawalEnabled}
                        title={
                          !isWithdrawalEnabled
                            ? 'Withdrawals are disabled for this scheme (Deposit Only)'
                            : 'Withdraw [W]'
                        }
                        data-node-id="4:4910"
                      >
                        <img src={txWithdrawArrowIcon} alt="" width="14" height="14" />
                        <span>Withdraw</span>
                        {!isWithdrawalEnabled && (
                          <span className="tx-lock-pill" title="Withdrawals Disabled">
                            Disabled
                          </span>
                        )}
                      </button>
                    </div>

                    {/* Transaction Mode Switcher */}
                    <div className="agent-tx-toggle-group" role="group" aria-label="Transaction Mode Switcher">
                      <button
                        type="button"
                        className={`agent-tx-toggle-btn ${transactMode === 'C' ? 'active-cash' : 'inactive-channel'}`}
                        onClick={() => {
                          setTransactMode('C')
                          setCompletedTx(null)
                        }}
                        disabled={isSubmitting}
                        data-node-id="4:4916"
                      >
                        <img src={txCashIcon} alt="" width="15" height="15" />
                        <span>Cash</span>
                      </button>
                      <button
                        type="button"
                        className={`agent-tx-toggle-btn ${transactMode === 'T' ? 'active-transfer' : 'inactive-channel'}`}
                        onClick={() => {
                          setTransactMode('T')
                          setCompletedTx(null)
                        }}
                        disabled={isSubmitting}
                        data-node-id="4:4921"
                      >
                        <img src={txTransferIcon} alt="" width="15" height="15" />
                        <span>Transfer</span>
                      </button>
                    </div>
                  </section>

                  {/* 3. Momentum & Target Tracker (Figma Node 4:4927) - Shown when customer is selected */}
                  {currentCustomer && monthlyTarget > 0 && (
                    <section className="agent-tx-card momentum-card" data-node-id="4:4927">
                      <div className="momentum-top">
                        <div className="momentum-metrics">
                          <span className="momentum-target-label">
                            {currentScheme?.name ? `${currentScheme.name} Target:` : 'Monthly Target:'}{' '}
                            <strong>{moneyShort(monthlyTarget)}</strong>
                          </span>
                          <span className="momentum-collected-label">
                            Collected: <strong>{moneyShort(collectedMonth)} ({targetPct}%)</strong>
                          </span>
                        </div>
                      </div>

                      <div className="momentum-progress-track" data-node-id="4:4948">
                        <div
                          className="momentum-progress-fill"
                          style={{ width: `${targetPct}%` }}
                          data-node-id="4:4949"
                        />
                      </div>
                    </section>
                  )}

                  {/* 4. Collection Amount & Projected Balance Card (Figma Node 4:4951) */}
                  <section className="agent-tx-card amount-card" data-node-id="4:4951">
                    <div className="amount-card-header">
                      <div className="amount-header-title">
                        <img src={txAmountIcon} alt="" width="16" height="16" />
                        <h2>{isDeposit ? 'ENTER COLLECTION AMOUNT' : 'ENTER PAYOUT AMOUNT'}</h2>
                      </div>
                    </div>

                    <div className="amount-input-box" data-node-id="4:4970">
                      <span className="currency-prefix">₹</span>
                      <input
                        type="number"
                        min="1"
                        step="any"
                        className="amount-number-input"
                        value={amount}
                        onChange={(e) => handleAmountChange(e.target.value)}
                        placeholder="0"
                        disabled={isSubmitting}
                        aria-label="Transaction Amount"
                      />
                    </div>

                    <div className="projected-bal-row" data-node-id="4:4977">
                      <div className="projected-bal-left">
                        <span>Balance After:</span>
                        <strong className={isDeposit ? 'text-emerald' : 'text-rust'}>
                          {currentCustomer ? money(projectedBalance) : '—'}
                        </strong>
                      </div>
                    </div>
                  </section>

                  {/* 5. Action Controls: Submit Transaction (Figma Node 4:5137) */}
                  <section className="agent-tx-actions-section" data-node-id="4:5137">
                    {isInsufficientBalance && (
                      <div className="agent-tx-balance-warning">
                        <span>⚠️ Amount ({money(parsedAmount)}) exceeds available balance ({money(currentLedgerBalance)})</span>
                      </div>
                    )}
                    <button
                      type="button"
                      className={`agent-tx-submit-btn ${!currentCustomer || !parsedAmount
                        ? 'is-disabled'
                        : isDeposit
                          ? 'is-deposit'
                          : 'is-withdraw'
                        }`}
                      onClick={handleCollectAndPrint}
                      disabled={!currentCustomer || !parsedAmount || isSubmitting || isInsufficientBalance}
                      data-node-id="4:5138"
                    >
                      <img src={txCollectPrintIcon} alt="" width="20" height="20" />
                      <span>
                        {!currentCustomer
                          ? 'Select Customer to Transact'
                          : isSubmitting
                            ? 'Committing to CBS...'
                            : isInsufficientBalance
                              ? 'Insufficient Balance for Withdrawal'
                              : isDeposit
                                ? 'Collect & Generate Slip'
                                : 'Disburse & Generate Slip'}
                      </span>
                    </button>
                  </section>
                </>
              )}
            </>
          )}
        </main>

        {/* Fixed Bottom Navigation (Matches Agent Shell) */}
        <AgentBottomNav
          activeTab="transact"
          onNavigateHome={onNavigateHome}
          onNavigateTransact={() => { }}
          onNavigateCustomers={onNavigateCustomers || onNavigateHome}
          onNavigateRoutes={onNavigateRoutes}
          onNavigateLedger={onNavigateLedger || onNavigateHome}
        />
      </div>

      <QrScannerModal
        isOpen={isQrScannerOpen}
        onClose={() => setIsQrScannerOpen(false)}
        onScanSuccess={handleQrScanSuccess}
      />
    </div >
  )
}

