import { useCallback, useEffect, useState } from 'react'
import '../pages/BankHomePage.css'
import UserMenu from './UserMenu'
import { dateText, licenseLabels } from './bankShellUtils'
import {
  getBankAgents,
  getPendingCancellationsCount,
  getPendingCustomerApprovalsCount,
} from '../services/bankService'
import { useToast } from '../context/ToastContext'
import { useSocketEvent } from '../hooks/useSocketEvent'

const BANK_LIMIT_ALERT_INTERVAL_MS = 5 * 60 * 1000
let lastBankLimitAlertAt = 0

export default function BankShell({
  active,
  bank,
  designation,
  displayName,
  user,
  pendingCancellationsCount,
  pendingCustomerApprovalsCount,
  onNavigate,
  onUserUpdated,
  onLoggedOut,
  onRefresh,
  isRefreshing,
  children,
}) {
  const [polledCount, setPolledCount] = useState(null)
  const [polledCustCount, setPolledCustCount] = useState(null)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const { toast } = useToast()

  useEffect(() => {
    let mounted = true

    const checkAgentLimits = async (force = false) => {
      try {
        const res = await getBankAgents().catch(() => null)
        if (!mounted || !Array.isArray(res?.agents)) return

        // The server applies the cash and holding-days rule; repeating it here let the two drift apart.
        const overLimit = res.agents.filter((a) => a.risk === 'breach')

        if (overLimit.length === 0) {
          lastBankLimitAlertAt = 0
          return
        }

        const now = Date.now()
        if (!force && now - lastBankLimitAlertAt < BANK_LIMIT_ALERT_INTERVAL_MS) {
          return
        }

        const msg =
          overLimit.length === 1
            ? `Agent ${overLimit[0].name} (${overLimit[0].agentCode}) has exceeded cash/days holding limit.`
            : `${overLimit.length} agents have exceeded holding limits: ${overLimit
                .slice(0, 3)
                .map((a) => a.name)
                .join(', ')}${overLimit.length > 3 ? '…' : ''}.`

        toast.warning(msg, 'Agent Limit Exceeded', 8000)
        lastBankLimitAlertAt = now
      } catch {
        // Ignore transient network errors
      }
    }

    checkAgentLimits(false)
    const timer = window.setInterval(() => checkAgentLimits(true), BANK_LIMIT_ALERT_INTERVAL_MS)
    return () => {
      mounted = false
      window.clearInterval(timer)
    }
  }, [toast])

  const fetchCounts = useCallback(async () => {
    try {
      const [cancelRes, custRes] = await Promise.all([
        getPendingCancellationsCount().catch(() => null),
        getPendingCustomerApprovalsCount().catch(() => null),
      ])
      if (cancelRes && typeof cancelRes.count === 'number') {
        setPolledCount(cancelRes.count)
      }
      if (custRes && typeof custRes.count === 'number') {
        setPolledCustCount(custRes.count)
      }
    } catch {
      // Silently ignore errors
    }
  }, [])

  useEffect(() => {
    void Promise.resolve().then(fetchCounts)

    const handleCountsChanged = () => fetchCounts()
    const handleStorage = (e) => {
      if (e.key === 'billsr:cancellations-updated' || e.key === 'billsr:customers-updated') {
        fetchCounts()
      }
    }

    window.addEventListener('bank:cancellations-updated', handleCountsChanged)
    window.addEventListener('bank:customers-updated', handleCountsChanged)
    window.addEventListener('storage', handleStorage)

    return () => {
      window.removeEventListener('bank:cancellations-updated', handleCountsChanged)
      window.removeEventListener('bank:customers-updated', handleCountsChanged)
      window.removeEventListener('storage', handleStorage)
    }
  }, [fetchCounts])

  useSocketEvent(
    ['transaction:cancellation_updated', 'customer:approval_pending', 'reconnect'],
    () => {
      fetchCounts()
    },
    { debounceMs: 300 },
  )

  useSocketEvent('agent:device_requested', ({ deviceName }) => {
    toast.info(`An agent's phone (${deviceName}) is waiting for approval in Agent Management.`, 'Phone Approval')
  })

  useSocketEvent('transaction:offline_refused', () => {
    toast.warning("An agent's offline collection was refused. See the Audit & Event Log in Agent Management.", 'Collection Not Recorded', 8000)
  })

  useSocketEvent('handover:submitted', () => {
    toast.info('An agent has submitted a new cash handover for verification.', 'New Handover')
  })

  const displayCount =
    polledCount !== null
      ? polledCount
      : typeof pendingCancellationsCount === 'number'
      ? pendingCancellationsCount
      : 0

  const displayCustCount =
    polledCustCount !== null
      ? polledCustCount
      : typeof pendingCustomerApprovalsCount === 'number'
      ? pendingCustomerApprovalsCount
      : 0

  const navItems = [
    {
      group: 'DAILY OPERATIONS',
      items: [
        { label: 'Dashboard', view: 'dashboard' },
        { label: 'Agent Management', view: 'agents' },
        {
          label: 'Customer Management',
          view: 'customers',
          badge: displayCustCount > 0 ? displayCustCount : undefined,
        },
        {
          label: 'Transactions',
          view: 'cancellations',
          badge: displayCount > 0 ? displayCount : undefined,
        },
        { label: 'Cash Handovers', view: 'handovers' },
        { label: 'Schemes & Receipts', view: 'schemes' },
      ],
    },
    {
      group: 'GOVERNANCE',
      items: [
        { label: 'Compliance & Params', view: 'compliance' },
        { label: 'Settings & License', view: 'settings' },
      ],
    },
  ]

  const currentPageLabel =
    navItems.flatMap((section) => section.items).find((item) => item.view === active)?.label ||
    'Dashboard'
  const bankName = bank?.name || user?.bankName || 'Bank Portal'

  return (
    <div className="bank-shell">
      {mobileMenuOpen && (
        <div
          className="bank-mobile-backdrop"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside className={`bank-sidebar ${mobileMenuOpen ? 'is-mobile-open' : ''}`}>
        <div className="bank-brand">
          <span className="bank-brand-mark">B</span>
          <span className="bank-brand-name">
            <span className="bank-brand-title-wrap">
              <strong>Billsr</strong>
              <span className="bank-role-pill">BANK</span>
            </span>
            <small>{currentPageLabel}</small>
          </span>
          <span className="bank-version">v3.0</span>
          <button
            type="button"
            className="bank-sidebar-close"
            aria-label="Close navigation menu"
            onClick={() => setMobileMenuOpen(false)}
          >
            ✕
          </button>
        </div>
        {navItems.map((section) => (
          <nav className="bank-nav" key={section.group} aria-label={section.group}>
            <p>{section.group}</p>
            {section.items.map((item) => (
              <a
                aria-current={item.view === active ? 'page' : undefined}
                className={item.view === active ? 'is-active' : ''}
                href="#top"
                key={item.label}
                onClick={(event) => {
                  event.preventDefault()
                  setMobileMenuOpen(false)
                  if (item.view && item.view !== active) onNavigate?.(item.view)
                }}
              >
                <span>{item.label}</span>
                {item.badge != null && <span className="nav-item-badge">{item.badge}</span>}
              </a>
            ))}
          </nav>
        ))}
        <div className="bank-sync">
          <span>AGENT SYNC <i /> Live</span>
          <code>Bank Core Unified</code>
        </div>
      </aside>

      <div className="bank-content" id="top">
        <header className="bank-topbar">
          <div className="bank-topbar-left">
            <button
              type="button"
              className="bank-mobile-menu-btn"
              aria-label="Open navigation menu"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen(true)}
            >
              <span />
              <span />
              <span />
            </button>
            <span className="bank-chip">{bankName}</span>
            {bank && (
              <span className={`bank-license bank-license-${bank.status}`}>
                {licenseLabels[bank.status]}: Expires {dateText(bank.licenseExpiry)} ({Math.max(bank.daysLeft, 0)} Days)
              </span>
            )}
          </div>
          <div className="bank-topbar-right">
            {onRefresh && (
              <button
                type="button"
                className="bank-topbar-refresh"
                onClick={onRefresh}
                disabled={isRefreshing}
                title="Reload live transactions & metrics"
              >
                <svg
                  className={`bank-refresh-icon ${isRefreshing ? 'is-spinning' : ''}`}
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="23 4 23 10 17 10" />
                  <polyline points="1 20 1 14 7 14" />
                  <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                </svg>
                <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
              </button>
            )}
            <UserMenu
              onLoggedOut={onLoggedOut}
              onUserUpdated={onUserUpdated}
              subtitle={designation || bankName}
              title={displayName}
              user={user ?? {}}
            />
          </div>
        </header>
        {children}
      </div>
    </div>
  )
}
