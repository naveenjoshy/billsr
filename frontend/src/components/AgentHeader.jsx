import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import UserMenu from './UserMenu'
import { UserUpdateContext } from '../context/UserUpdateContext'
import { createAgentTransaction } from '../services/agentService'
import { useToast } from '../context/ToastContext'
import {
  getOfflineUserKey,
  listOfflineTransactions,
  describeFailedEntries,
  OUTBOX_UPDATED_EVENT,
  removeOfflineTransaction,
  retryFailedTransactions,
  syncOfflineTransactions,
} from '../utils/offlineCollections'
import './AgentHeader.css'

/**
 * Unified Agent Page Header
 * Adopts the exact high-fidelity brand & profile header from Home Page
 * and standardizes it across all Agent screens.
 */
export default function AgentHeader({
  subtitle = 'Dashboard',
  user,
  agent,
  onLoggedOut,
  rightAction,
}) {
  const onUserUpdated = useContext(UserUpdateContext)
  const { toast } = useToast()

  const agentDisplayName = agent?.name || user?.name || ''
  const bankName = agent?.bankName || user?.bankName || ''
  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  const [pendingCount, setPendingCount] = useState(0)
  const [failedCount, setFailedCount] = useState(0)
  const [isSyncing, setIsSyncing] = useState(false)
  // The guard is a ref and the effects depend on the id: state or new objects here would restart the upload forever.
  const syncingRef = useRef(false)
  const userKey = getOfflineUserKey(user || agent)

  const refreshOutboxCounts = useCallback(async () => {
    const items = await listOfflineTransactions(userKey)
    setPendingCount(items.filter((i) => i.status === 'pending').length)
    setFailedCount(items.filter((i) => i.status === 'failed').length)
  }, [userKey])

  const handleDiscardFailed = async () => {
    const failed = (await listOfflineTransactions(userKey)).filter((i) => i.status === 'failed')
    if (failed.length === 0) return refreshOutboxCounts()
    const ok = window.confirm(
      `Discard ${failed.length} failed collection${failed.length > 1 ? 's' : ''}?\n\n` +
        'These were NOT recorded. Note them down first, then record again any the customer still paid.\n\n' +
        describeFailedEntries(failed),
    )
    if (!ok) return
    await Promise.all(failed.map((i) => removeOfflineTransaction(i.clientTxId)))
    await refreshOutboxCounts()
  }

  const handleSync = useCallback(
    async (silent = false, isRetry = false) => {
      if (syncingRef.current || (typeof navigator !== 'undefined' && !navigator.onLine)) return
      syncingRef.current = true
      setIsSyncing(true)
      try {
        const res = await syncOfflineTransactions(userKey, createAgentTransaction)
        await refreshOutboxCounts()
        if (!isRetry && res.blockedMessage && res.remainingCount > 0) {
          toast.error(`${res.blockedMessage} ${res.remainingCount} offline collection(s) are not uploaded.`, 'Sync Blocked')
        }
        if (res.syncedCount > 0) {
          toast.success(
            `Synced ${res.syncedCount} offline collection${res.syncedCount > 1 ? 's' : ''}.`,
            'Sync Complete',
          )
        } else if (!silent && res.failedCount > 0) {
          toast.error(
            `${res.failedCount} offline collection${res.failedCount > 1 ? 's' : ''} failed validation.`,
            'Sync Needs Attention',
          )
        }
      } finally {
        syncingRef.current = false
        setIsSyncing(false)
      }
    },
    [userKey, refreshOutboxCounts, toast],
  )

  const handleRetryFailed = async () => {
    await retryFailedTransactions(userKey)
    await handleSync(false)
  }

  useEffect(() => {
    let cancelled = false
    const loadAndMaybeSync = async (isRetry = false) => {
      const items = await listOfflineTransactions(userKey)
      if (cancelled) return
      const pending = items.filter((i) => i.status === 'pending').length
      const failed = items.filter((i) => i.status === 'failed').length
      setPendingCount(pending)
      setFailedCount(failed)
      if (pending > 0 && (typeof navigator === 'undefined' || navigator.onLine)) {
        await handleSync(true, isRetry)
      }
    }
    loadAndMaybeSync()

    const onOutboxUpdated = () => refreshOutboxCounts()
    const onOnline = () => {
      setIsOnline(true)
      handleSync(true)
    }
    const onOffline = () => setIsOnline(false)

    // A server outage raises no 'online' event, so try the waiting entries again every minute.
    const retryTimer = setInterval(() => loadAndMaybeSync(true), 60 * 1000)

    window.addEventListener(OUTBOX_UPDATED_EVENT, onOutboxUpdated)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      cancelled = true
      clearInterval(retryTimer)
      window.removeEventListener(OUTBOX_UPDATED_EVENT, onOutboxUpdated)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [userKey, refreshOutboxCounts, handleSync])

  return (
    <header className="agent-unified-header" aria-label="Agent Page Header">
      <div className="agent-unified-header-row">
        {/* Left Side: Brand Identity */}
        <div className="agent-unified-header-left">
          <div className="agent-unified-brand">
            <div className="agent-unified-brand-mark">
              <span className="agent-unified-brand-letter">B</span>
            </div>
            <div className="agent-unified-brand-text">
              <div className="agent-unified-brand-title-wrap">
                <span className="agent-unified-brand-name">Billsr</span>
                <span className="agent-unified-role-pill">AGENT</span>
              </div>
              <span className="agent-unified-brand-sub">{subtitle}</span>
            </div>
          </div>
        </div>

        {/* Right Side: Offline/Sync status + Optional Action + UserMenu */}
        <div className="agent-unified-header-right">
          {!isOnline && (
            <span className="agent-offline-pill" title="Working offline — collections will be queued locally">
              Offline
            </span>
          )}
          {(pendingCount > 0 || failedCount > 0) && (
            <button
              type="button"
              className={`agent-sync-pill ${failedCount > 0 ? 'has-failed' : ''}`}
              disabled={isSyncing || (pendingCount > 0 && !isOnline)}
              onClick={() => (pendingCount > 0 ? handleSync(false) : handleDiscardFailed())}
              title={
                pendingCount === 0
                  ? 'Failed collections were not recorded. Click to discard them.'
                  : !isOnline
                    ? 'Waiting for network connection to sync'
                    : 'Sync queued offline collections now'
              }
            >
              {isSyncing
                ? 'Syncing…'
                : pendingCount > 0
                  ? `Sync (${pendingCount})`
                  : `${failedCount} Failed`}
            </button>
          )}
          {failedCount > 0 && (
            <button type="button" className="agent-sync-pill" disabled={isSyncing || !isOnline} onClick={handleRetryFailed}>
              Retry
            </button>
          )}
          {rightAction}
          <UserMenu
            onLoggedOut={onLoggedOut ?? (() => { window.location.href = '/' })}
            onUserUpdated={onUserUpdated}
            subtitle={bankName}
            title={agentDisplayName}
            user={user ?? {}}
          />
        </div>
      </div>
    </header>
  )
}
