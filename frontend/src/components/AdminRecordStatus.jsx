import { useState } from 'react'
import { getAdminRecords, updateAdminRecordStatus } from '../services/adminService'
import { useToast } from '../context/ToastContext'
import { istDayKey } from '../utils/dateFormat'
import './AdminRecordStatus.css'

// Nothing loads when the page opens. Records load only after "Show details" is clicked.
const TYPES = [
  { key: 'receipts', label: 'Receipts' },
  { key: 'customers', label: 'Customers' },
  { key: 'agents', label: 'Agents' },
  { key: 'handovers', label: 'Handovers' },
]

const STATUS_OPTIONS = {
  receipts: [
    { value: 'A', label: 'Approved' },
    { value: 'P', label: 'Pending' },
    { value: 'C', label: 'Cancelled' },
  ],
  customers: [
    { value: 'A', label: 'Active' },
    { value: 'I', label: 'Inactive' },
    { value: 'P', label: 'Pending bank approval', disabled: true },
    { value: 'R', label: 'Rejected', disabled: true },
  ],
  agents: [
    { value: 'Active', label: 'Active' },
    { value: 'Suspended', label: 'Suspended' },
  ],
  handovers: [
    { value: 'Verified', label: 'Verified' },
    { value: 'Pending', label: 'Pending verification' },
  ],
}

const PERIODS = [
  { key: 'all', label: 'All time' },
  { key: 'today', label: 'Today' },
  { key: '7days', label: 'Last 7 days' },
  { key: '30days', label: 'Last 30 days' },
  { key: 'custom', label: 'Custom range' },
]

const DAY_MS = 24 * 60 * 60 * 1000

const labelFor = (kind, status) =>
  STATUS_OPTIONS[kind].find((option) => option.value === status)?.label || status

// Only these can be chosen as a new status. Disabled options are shown as the current state, not as a choice.
const isChangeable = (kind, status) => STATUS_OPTIONS[kind].some((option) => option.value === status && !option.disabled)

export default function AdminRecordStatus() {
  const { toast } = useToast()
  const [kind, setKind] = useState('receipts')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [period, setPeriod] = useState('all')
  const [fromDay, setFromDay] = useState('')
  const [toDay, setToDay] = useState('')
  const [records, setRecords] = useState(null)
  const [isLoading, setIsLoading] = useState(false)
  const [drafts, setDrafts] = useState({})
  const [savingId, setSavingId] = useState(null)

  const chooseType = (nextKind) => {
    setKind(nextKind)
    setStatusFilter('')
    setSearch('')
    setRecords(null)
    setDrafts({})
  }

  // Days in India time. 'Last 7 days' includes today.
  const dayRange = () => {
    const today = istDayKey()
    if (period === 'today') return { from: today, to: today }
    if (period === '7days' || period === '30days') {
      const days = period === '7days' ? 7 : 30
      return { from: istDayKey(new Date(Date.now() - (days - 1) * DAY_MS)), to: today }
    }
    if (period === 'custom') return { from: fromDay, to: toDay }
    return { from: '', to: '' }
  }

  const showDetails = async () => {
    if (period === 'custom' && (!fromDay || !toDay)) {
      toast.error('Pick both a from date and a to date.')
      return
    }
    setIsLoading(true)
    try {
      const res = await getAdminRecords({ kind, q: search.trim(), status: statusFilter, ...dayRange() })
      setRecords(res.records)
      setDrafts({})
    } catch (error) {
      toast.error(error.message)
    } finally {
      setIsLoading(false)
    }
  }

  const draftFor = (record) => drafts[record.id] || { status: record.status, reason: '' }

  const editDraft = (record, patch) =>
    setDrafts((current) => ({ ...current, [record.id]: { ...draftFor(record), ...patch } }))

  const save = async (record) => {
    const draft = draftFor(record)
    if (!draft.reason.trim()) {
      toast.error('Enter a reason before saving.')
      return
    }
    setSavingId(record.id)
    try {
      const res = await updateAdminRecordStatus(kind, record.id, { status: draft.status, reason: draft.reason.trim() })
      setRecords((current) =>
        current.map((row) => (row.id === record.id ? { ...row, status: res.record.status } : row)),
      )
      setDrafts((current) => {
        const next = { ...current }
        delete next[record.id]
        return next
      })
      toast.success(res.unchanged ? 'Status was already set.' : 'Status updated.')
    } catch (error) {
      toast.error(error.message)
    } finally {
      setSavingId(null)
    }
  }

  return (
    <section className="admin-record-status">
      <div className="admin-page-heading">
        <div>
          <h1>Record Status</h1>
          <p>Change the status of receipts, customers and agents, including ones a bank or agent has cancelled, deactivated or suspended.</p>
        </div>
      </div>

      <div className="admin-table-toolbar">
        <div className="admin-record-filters">
        <div className="admin-filter-tabs" role="tablist" aria-label="Record type">
          {TYPES.map((type) => (
            <button
              aria-selected={kind === type.key}
              className={kind === type.key ? 'is-active' : ''}
              key={type.key}
              onClick={() => chooseType(type.key)}
              role="tab"
              type="button"
            >
              {type.label}
            </button>
          ))}
        </div>
        <label>
          <select aria-label="Status" className="admin-record-input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            {STATUS_OPTIONS[kind].filter((option) => !option.disabled).map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label>
          <select aria-label="Time period" className="admin-record-input" value={period} onChange={(e) => setPeriod(e.target.value)}>
            {PERIODS.map((option) => (
              <option key={option.key} value={option.key}>{option.label}</option>
            ))}
          </select>
        </label>
        {period === 'custom' && (
          <>
            <input aria-label="From date" className="admin-record-input" type="date" value={fromDay} max={toDay || undefined} onChange={(e) => setFromDay(e.target.value)} />
            <input aria-label="To date" className="admin-record-input" type="date" value={toDay} min={fromDay || undefined} onChange={(e) => setToDay(e.target.value)} />
          </>
        )}
        </div>
        <div className="admin-record-search">
        {kind !== 'handovers' && (
          <label className="admin-table-search">
            <input
              aria-label="Search"
              onChange={(e) => setSearch(e.target.value)}
              placeholder={kind === 'receipts' ? 'Receipt number' : kind === 'customers' ? 'Customer name or account' : 'Agent name or ID'}
              value={search}
            />
          </label>
        )}
        <button className="admin-primary-button" disabled={isLoading} onClick={showDetails} type="button">
          {isLoading ? 'Loading...' : 'Show details'}
        </button>
        </div>
      </div>

      {records === null ? (
        <p role="status">Choose a type and filters, then click Show details.</p>
      ) : records.length === 0 ? (
        <p role="status">No matching records.</p>
      ) : (
        <div className="admin-table-scroll">
          <table className="admin-bank-table admin-record-table">
            <thead>
              <tr>
                <th>Record</th>
                <th>Bank</th>
                <th>Detail</th>
                <th>Current</th>
                <th>New status</th>
                <th>Reason</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {records.map((record) => {
                const draft = draftFor(record)
                // Only the bank can approve or reject a new customer.
                const awaitingBank = kind === 'customers' && ['P', 'R'].includes(record.status)
                return (
                  <tr key={record.id}>
                    <td>{record.label}</td>
                    <td>{record.bank}</td>
                    <td>{record.detail}</td>
                    <td>{labelFor(kind, record.status)}</td>
                    <td>
                      <select
                        aria-label="New status"
                        className="admin-record-input"
                        disabled={awaitingBank}
                        onChange={(e) => editDraft(record, { status: e.target.value })}
                        value={draft.status}
                      >
                        {STATUS_OPTIONS[kind].map((option) => (
                          <option disabled={option.disabled} key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        aria-label="Reason"
                        className="admin-record-input"
                        maxLength={500}
                        onChange={(e) => editDraft(record, { reason: e.target.value })}
                        value={draft.reason}
                      />
                    </td>
                    <td>
                      <button
                        className="admin-primary-button"
                        disabled={awaitingBank || savingId === record.id || !isChangeable(kind, draft.status)}
                        onClick={() => save(record)}
                        type="button"
                      >
                        {savingId === record.id ? 'Saving...' : 'Save'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
