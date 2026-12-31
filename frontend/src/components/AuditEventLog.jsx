import { useEffect, useMemo, useRef, useState } from 'react'
import { csvCell, downloadCsv } from '../utils/csv'
import { getBankAuditEvents } from '../services/bankService'
import './AuditEventLog.css'
import { istDayEnd, istDayKey, istDayStart } from '../utils/dateFormat'
import { Loader } from './Loader'

const PRESETS = [
  { key: 'all', label: 'All Time' },
  { key: 'today', label: 'Today' },
  { key: '7days', label: 'Last 7 Days' },
  { key: '30days', label: 'Last 30 Days' },
  { key: 'custom', label: 'Custom Range' },
]

const TYPE_OPTIONS = [
  { key: 'all', label: 'All Event Types' },
  { key: 'warning', label: 'Alerts & Warnings' },
  { key: 'settlement', label: 'Vault Settlements' },
  { key: 'info', label: 'System & Security' },
]

export default function AuditEventLog({ isOpen, onClose, initialEvents = [] }) {
  const [events, setEvents] = useState(initialEvents)
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [datePreset, setDatePreset] = useState('all')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [searchTerm, setSearchTerm] = useState('')
  // Set while the server holds older events than those shown: the dates asked for and where to carry on.
  const [older, setOlder] = useState(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  // Counts list reloads, so an "older" reply for a previous date choice is dropped.
  const listVersion = useRef(0)
  const initialRef = useRef(initialEvents)

  // A page refresh adds its new events on top and keeps the older ones already loaded.
  useEffect(() => {
    initialRef.current = initialEvents
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEvents((shown) => {
      const fresh = initialEvents.filter((e) => !shown.some((s) => s.id === e.id))
      return fresh.length ? [...fresh, ...shown] : shown
    })
  }, [initialEvents])

  // Escape key listener
  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  const handlePrintLog = () => {
    document.body.classList.add('printing-audit-log')
    window.print()
    setTimeout(() => {
      document.body.classList.remove('printing-audit-log')
    }, 1500)
  }

  // Fetch full audit events from server
  useEffect(() => {
    if (!isOpen) return
    let active = true
    listVersion.current += 1
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    setLoadingOlder(false)
    setLoadFailed(false)
    setOlder(null)

    // The chosen dates go to the server: it returns only the newest 100, so filtering here alone would miss older days.
    const daysBack = { today: 0, '7days': 7, '30days': 30 }[datePreset]
    const fromDay = datePreset === 'custom' ? startDate : daysBack === undefined ? '' : istDayKey(new Date(Date.now() - daysBack * 24 * 3600 * 1000))
    const toDay = datePreset === 'custom' ? endDate : daysBack === undefined ? '' : istDayKey()

    getBankAuditEvents({ startDate: fromDay, endDate: toDay })
      .then((res) => {
        // With dates chosen, an empty answer is a real answer.
        if (active && res?.events && (res.events.length > 0 || fromDay || toDay)) {
          setEvents(res.events)
          if (res.hasMore) setOlder({ startDate: fromDay, endDate: toDay, before: res.oldest })
        } else if (active && initialRef.current.length > 0) {
          setEvents(initialRef.current)
        }
      })
      .catch(() => {
        if (active) setLoadFailed(true)
        if (active && initialRef.current.length > 0) {
          setEvents(initialRef.current)
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [isOpen, datePreset, startDate, endDate])

  const handleLoadOlder = async () => {
    const version = listVersion.current
    setLoadingOlder(true)
    try {
      const res = await getBankAuditEvents(older)
      if (version !== listVersion.current) return
      setEvents((shown) => [...shown, ...res.events.filter((e) => !shown.some((s) => s.id === e.id))])
      setOlder(res.hasMore ? { ...older, before: res.oldest } : null)
    } catch {
      if (version === listVersion.current) setLoadFailed(true)
    } finally {
      if (version === listVersion.current) setLoadingOlder(false)
    }
  }

  // Filter events by date range, type, and search term
  const filteredEvents = useMemo(() => {
    const now = new Date()
    let startBoundary = null
    let endBoundary = null

    if (datePreset === 'today') {
      startBoundary = istDayStart(istDayKey(now))
      endBoundary = istDayEnd(istDayKey(now))
    } else if (datePreset === '7days') {
      startBoundary = new Date(now.getTime() - 7 * 24 * 3600 * 1000)
      endBoundary = new Date()
    } else if (datePreset === '30days') {
      startBoundary = new Date(now.getTime() - 30 * 24 * 3600 * 1000)
      endBoundary = new Date()
    } else if (datePreset === 'custom') {
      if (startDate) {
        startBoundary = new Date(`${startDate}T00:00:00`)
      }
      if (endDate) {
        endBoundary = new Date(`${endDate}T23:59:59`)
      }
    }

    const term = searchTerm.trim().toLowerCase()

    return events.filter((evt) => {
      // Date filter
      if (startBoundary || endBoundary) {
        const evtTime = evt.timestamp
          ? new Date(evt.timestamp).getTime()
          : evt.date
            ? new Date(evt.date).getTime()
            : null

        if (evtTime && !Number.isNaN(evtTime)) {
          if (startBoundary && evtTime < startBoundary.getTime()) return false
          if (endBoundary && evtTime > endBoundary.getTime()) return false
        }
      }

      // Type filter
      if (typeFilter !== 'all') {
        if (typeFilter === 'warning' && evt.type !== 'warning' && evt.type !== 'danger') {
          return false
        }
        if (typeFilter === 'settlement' && evt.type !== 'settlement') {
          return false
        }
        if (typeFilter === 'info' && evt.type !== 'info') {
          return false
        }
      }

      // Search term
      if (term) {
        const matches =
          evt.description?.toLowerCase().includes(term) ||
          evt.source?.toLowerCase().includes(term) ||
          evt.time?.toLowerCase().includes(term) ||
          evt.date?.toLowerCase().includes(term)
        if (!matches) return false
      }

      return true
    })
  }, [events, datePreset, startDate, endDate, typeFilter, searchTerm])

  if (!isOpen) return null

  // Export filtered events to CSV
  const handleExportCSV = () => {
    if (!filteredEvents.length) return
    const headers = ['Event ID', 'Date', 'Time', 'Type', 'Source', 'Description']
    const rows = filteredEvents.map((e) =>
      [e.id, e.date, e.time, e.type || 'info', e.source, e.description].map(csvCell),
    )

    downloadCsv(`system_audit_events_${istDayKey()}.csv`, [headers.join(','), ...rows.map((r) => r.join(','))])
  }

  const handleResetFilters = () => {
    setDatePreset('all')
    setStartDate('')
    setEndDate('')
    setTypeFilter('all')
    setSearchTerm('')
  }

  return (
    <div
      className="am-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.()
      }}
    >
      <div
        className="am-modal-content ael-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="audit-log-modal-title"
      >
        {/* Modal Header */}
        <div className="am-modal-header ael-header">
          <div className="ael-header-title-wrap">
            <div className="ael-icon-circle">
              <svg viewBox="0 0 20 20" fill="currentColor">
                <path
                  fillRule="evenodd"
                  d="M10 18a8 8 0 100-16 8 8 0 000-16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z"
                  clipRule="evenodd"
                />
              </svg>
            </div>
            <div>
              <div className="ael-title-row">
                <h3 id="audit-log-modal-title" className="am-modal-title">
                  Audit &amp; System Event Log
                </h3>
                <span className="live-feed-tag">Live System Feed</span>
              </div>
              <p className="ael-subtitle">
                Cryptographic audit trail of limit alerts, route reallocations, and vault settlements
              </p>
            </div>
          </div>
          <button
            type="button"
            className="am-modal-close"
            onClick={onClose}
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Filter Controls Bar */}
        <div className="ael-controls-bar">
          {/* Preset Buttons */}
          <div className="ael-presets-row">
            <span className="ael-filter-label">DATE RANGE:</span>
            <div className="ael-preset-pills">
              {PRESETS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  className={`ael-pill-btn ${datePreset === p.key ? 'is-active' : ''}`}
                  onClick={() => setDatePreset(p.key)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Date Picker Inputs (Shown when 'custom' is selected or always available) */}
          {datePreset === 'custom' && (
            <div className="ael-custom-date-row">
              <div className="ael-date-field">
                <label htmlFor="ael-start-date">From Date</label>
                <input
                  id="ael-start-date"
                  type="date"
                  className="ael-date-input"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
              <span className="ael-date-sep">to</span>
              <div className="ael-date-field">
                <label htmlFor="ael-end-date">To Date</label>
                <input
                  id="ael-end-date"
                  type="date"
                  className="ael-date-input"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
              {(startDate || endDate) && (
                <button
                  type="button"
                  className="ael-clear-dates-btn"
                  onClick={() => {
                    setStartDate('')
                    setEndDate('')
                  }}
                >
                  Clear Range
                </button>
              )}
            </div>
          )}

          {/* Secondary Filters: Type & Keyword */}
          <div className="ael-secondary-filter-row">
            <div className="ael-search-box">
              <svg viewBox="0 0 20 20" fill="currentColor" className="ael-search-icon">
                <path
                  fillRule="evenodd"
                  d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z"
                  clipRule="evenodd"
                />
              </svg>
              <input
                type="text"
                placeholder="Search event descriptions or sources..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="ael-search-input"
              />
              {searchTerm && (
                <button
                  type="button"
                  className="ael-search-clear"
                  onClick={() => setSearchTerm('')}
                >
                  ✕
                </button>
              )}
            </div>

            <div className="ael-type-select-wrap">
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="ael-type-select"
                aria-label="Filter by event type"
              >
                {TYPE_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Results Metadata & Export Bar */}
        <div className="ael-meta-bar">
          <span className="ael-count-text">
            Showing <strong>{filteredEvents.length}</strong> of{' '}
            {events.length} recorded events
            {datePreset !== 'all' && (
              <span className="ael-active-filter-tag"> • Filtered by date</span>
            )}
            {older && ' • Older events are not loaded yet, so filters and export leave them out.'}
          </span>
          <div className="ael-meta-actions">
            {older && (
              <button type="button" className="ael-btn-reset-filters" onClick={handleLoadOlder} disabled={loadingOlder}>
                {loadingOlder ? 'Loading…' : 'Load older'}
              </button>
            )}
            {(datePreset !== 'all' || typeFilter !== 'all' || searchTerm) && (
              <button
                type="button"
                className="ael-btn-reset-filters"
                onClick={handleResetFilters}
              >
                Reset Filters
              </button>
            )}
            <button
              type="button"
              className="ael-btn-export"
              onClick={handleExportCSV}
              disabled={loading || loadFailed || filteredEvents.length === 0}
            >
              <svg viewBox="0 0 20 20" fill="currentColor">
                <path
                  fillRule="evenodd"
                  d="M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm3.293-7.707a1 1 0 011.414 0L9 10.586V3a1 1 0 112 0v7.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z"
                  clipRule="evenodd"
                />
              </svg>
              Export CSV
            </button>
          </div>
        </div>

        {/* Scrollable Event List */}
        <div className="ael-body-list">
          {loading && (
            <div className="ael-state-empty">
              <Loader />
            </div>
          )}

          {!loading && loadFailed && (
            <div className="ael-state-empty" role="alert">
              Could not load history, so this list may be incomplete. Close this box and open it again.
            </div>
          )}

          {!loading && !loadFailed && filteredEvents.length === 0 && (
            <div className="ael-state-empty">
              <svg viewBox="0 0 20 20" fill="currentColor" className="ael-empty-icon">
                <path
                  fillRule="evenodd"
                  d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z"
                  clipRule="evenodd"
                />
              </svg>
              <h4>No Audit Events Match the Selected Date Range</h4>
              <p>Try selecting a broader date range or clearing your keyword filter.</p>
              <button
                type="button"
                className="ael-btn-reset-dates"
                onClick={handleResetFilters}
              >
                Reset All Filters
              </button>
            </div>
          )}

          {!loading &&
            filteredEvents.map((evt) => {
              const isWarning = evt.type === 'warning' || evt.type === 'danger'
              const isSettlement = evt.type === 'settlement'

              return (
                <div key={evt.id} className="ael-event-row">
                  <div
                    className={`ael-icon-box ${
                      isWarning
                        ? 'icon-warning'
                        : isSettlement
                          ? 'icon-settlement'
                          : 'icon-info'
                    }`}
                  >
                    {isSettlement ? (
                      <svg viewBox="0 0 20 20" fill="currentColor">
                        <path
                          fillRule="evenodd"
                          d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
                          clipRule="evenodd"
                        />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 20 20" fill="currentColor">
                        <path
                          fillRule="evenodd"
                          d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
                          clipRule="evenodd"
                        />
                      </svg>
                    )}
                  </div>

                  <div className="ael-event-content">
                    <p className="ael-event-desc">{evt.description}</p>
                    <div className="ael-event-footer">
                      <span className="ael-event-time">
                        {[evt.date, evt.time].filter(Boolean).join(' • ')}
                      </span>
                      <span className="ael-source-tag">{evt.source || 'Audit Core'}</span>
                      {evt.user && (
                        <span className="ael-user-tag">By {evt.user}</span>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
        </div>

        {/* Modal Footer */}
        <div className="ael-footer">
          <span className="ael-footer-note">
            Logs are cryptographically linked to audit trail records.
          </span>
          <div className="ael-footer-actions">
            <button
              type="button"
              className="ael-print-btn"
              onClick={handlePrintLog}
              title="Print visible audit log report"
            >
              <svg viewBox="0 0 20 20" fill="currentColor" className="btn-icon">
                <path fillRule="evenodd" d="M5 4v3H4a2 2 0 00-2 2v3a2 2 0 002 2h1v2a2 2 0 002 2h6a2 2 0 002-2v-2h1a2 2 0 002-2V9a2 2 0 00-2-2h-1V4a2 2 0 00-2-2H7a2 2 0 00-2 2zm8 0H7v3h6V4zm0 8H7v4h6v-4z" clipRule="evenodd" />
              </svg>
              Print Log
            </button>
            <button
              type="button"
              className="am-modal-btn-cancel"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
