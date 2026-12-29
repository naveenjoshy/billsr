import { useCallback, useEffect, useState } from 'react'
import BrandHeader from '../components/BrandHeader'
import FormField from '../components/FormField'
import emailIcon from '../assets/email-icon.svg'
import {
  getCustomerProfile,
  getCustomerStatement,
  logoutCustomer,
  sendCustomerCode,
  verifyCustomerCode,
} from '../services/customerPortalService'
import { money } from '../utils/money'
import { formatDateDDMMYYYY, istDayKey } from '../utils/dateFormat'
import '../App.css'
import './CustomerPortalPage.css'

const RANGES = [
  ['today', 'Today'],
  ['week', 'This Week'],
  ['month', 'This Month'],
  ['financialYear', 'This Financial Year'],
  ['custom', 'Custom Range'],
]

function CustomerLogin({ onSignedIn }) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')

  const run = async (action) => {
    setBusy(true)
    setStatus('')
    try {
      await action()
    } catch (error) {
      setStatus(error.message)
    } finally {
      setBusy(false)
    }
  }

  const sendCode = () => run(async () => {
    const res = await sendCustomerCode(email).catch((error) => {
      // Refused by a limit: a code already in the inbox still works, and the page may have reloaded since.
      if (error.status === 429) setCodeSent(true)
      throw error
    })
    setCodeSent(true)
    setStatus(res.message)
  })

  const handleSubmit = (event) => {
    event.preventDefault()
    if (!codeSent) return sendCode()
    return run(async () => {
      await verifyCustomerCode(email, code)
      await onSignedIn()
    })
  }

  return (
    <main className="login-page">
      <div className="login-content">
        <section className="login-card" aria-labelledby="portal-title">
          <BrandHeader />
          <form className="login-form" onSubmit={handleSubmit}>
            <h2 className="cp-login-title">Customer Statements</h2>
            <FormField htmlFor="cp-email" icon={emailIcon} label="Your email">
              <input id="cp-email" type="email" autoComplete="email" required value={email}
                disabled={busy || codeSent} onChange={(e) => setEmail(e.target.value)} />
            </FormField>
            {codeSent && (
              <FormField htmlFor="cp-code" label="6-digit code from your email">
                <input id="cp-code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6}
                  required value={code} disabled={busy} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
              </FormField>
            )}
            <button className="submit-button" type="submit" disabled={busy}>
              {busy ? 'Please wait...' : codeSent ? 'View my account' : 'Email me a code'}
            </button>
            {codeSent && (
              <>
                <button className="login-link-button" type="button" disabled={busy} onClick={sendCode}>Send a new code</button>
                <button className="login-link-button" type="button" disabled={busy}
                  onClick={() => { setCodeSent(false); setCode(''); setStatus('') }}>Use a different email</button>
              </>
            )}
            <p aria-live="polite" className="form-status">{status}</p>
          </form>
        </section>
      </div>
    </main>
  )
}

function Statement({ account, onExpired }) {
  const [range, setRange] = useState('month')
  const [startDate, setStartDate] = useState(() => istDayKey())
  const [endDate, setEndDate] = useState(() => istDayKey())
  const [result, setResult] = useState({ key: '', data: null, error: '' })

  const params = range === 'custom' ? { range, startDate, endDate } : { range }
  const query = new URLSearchParams(params).toString()
  const key = `${account.id}?${query}`

  useEffect(() => {
    let cancelled = false
    getCustomerStatement(account.id, new URLSearchParams(query))
      .then((data) => { if (!cancelled) setResult({ key, data, error: '' }) })
      .catch((error) => {
        if (cancelled) return
        if (error.status === 401) onExpired()
        else setResult({ key, data: null, error: error.message })
      })
    return () => { cancelled = true }
  }, [account.id, query, key, onExpired])

  const loading = result.key !== key
  const data = loading ? null : result.data

  return (
    <section className="cp-card" aria-labelledby="cp-statement-title">
      <h2 id="cp-statement-title">Collection Statement</h2>
      <div className="cp-filters">
        <label>Period
          <select value={range} onChange={(e) => setRange(e.target.value)}>
            {RANGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {range === 'custom' && (
          <>
            <label>From<input type="date" value={startDate} max={endDate} onChange={(e) => setStartDate(e.target.value)} /></label>
            <label>To<input type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} /></label>
          </>
        )}
      </div>

      {loading && <p role="status">Loading statement...</p>}
      {!loading && result.error && <p role="alert" className="cp-error">{result.error}</p>}
      {data && (
        <>
          <p className="cp-muted">
            {range === 'custom' ? 'Custom range' : data.period.label}: {formatDateDDMMYYYY(data.period.startDate)} to {formatDateDDMMYYYY(data.period.endDate)}
          </p>
          <dl className="cp-totals">
            <div><dt>Opening</dt><dd>{money(data.openingBalance)}</dd></div>
            <div><dt>Deposits</dt><dd>{money(data.summary.receipts.total)}</dd></div>
            <div><dt>Withdrawals</dt><dd>{money(data.summary.payments.total)}</dd></div>
            {data.summary.resetAmount > 0 && <div><dt>Month reset</dt><dd>-{money(data.summary.resetAmount)}</dd></div>}
            <div><dt>Closing</dt><dd>{money(data.summary.closingBalance)}</dd></div>
          </dl>
          {data.transactions.length === 0 ? (
            <p className="cp-muted">No collections in this period.</p>
          ) : (
            <div className="cp-table-wrap">
              <table>
                <thead>
                  <tr><th>Date</th><th>Receipt</th><th>Scheme</th><th>Type</th><th>Amount</th><th>Balance</th></tr>
                </thead>
                <tbody>
                  {data.transactions.map((t) => (
                    <tr key={t._id} className={t.statusCode === 'C' ? 'cp-cancelled' : ''}>
                      <td>{t.date}<small>{t.time}</small></td>
                      <td>{t.receiptNo}{t.statusCode !== 'A' && <small>{t.status}</small>}</td>
                      <td>{t.scheme}</td>
                      <td>{t.transactType === 'W' ? 'Withdrawal' : 'Deposit'}<small>{t.mode}</small></td>
                      <td>{money(t.amount)}</td>
                      <td>{money(t.runningBalance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  )
}

export default function CustomerPortalPage() {
  // null: still checking; false: signed out; otherwise the profile.
  const [profile, setProfile] = useState(null)
  const [accountId, setAccountId] = useState('')
  const [error, setError] = useState('')

  const signedOut = useCallback(() => setProfile(false), [])
  const loadProfile = useCallback(async () => {
    try {
      setProfile(await getCustomerProfile())
      setError('')
    } catch (err) {
      if (err.status !== 401) setError(err.message)
      setProfile(false)
    }
  }, [])

  useEffect(() => {
    getCustomerProfile()
      .then(setProfile)
      .catch((err) => {
        if (err.status !== 401) setError(err.message)
        setProfile(false)
      })
  }, [])

  const logout = async () => {
    await logoutCustomer().catch(() => {})
    signedOut()
  }

  if (profile === null) return <main className="login-page"><p role="status">Loading...</p></main>
  if (profile === false) {
    return (
      <>
        {error && <p role="alert" className="cp-error cp-banner">{error}</p>}
        <CustomerLogin onSignedIn={loadProfile} />
      </>
    )
  }

  const account = profile.accounts.find((a) => a.id === accountId) ?? profile.accounts[0]
  const details = account && [
    ['Account number', account.accountNo],
    ['Shop', account.shopName],
    ['Category', account.category],
    ['Phone', account.phone],
    ['Email', profile.email],
    ['Address', account.address],
    ['Bank phone', account.bankPhone],
    ['Agent', [account.agentName, account.agentPhone].filter(Boolean).join(', ')],
    ['Schemes', account.schemes.map((s) => (s.monthlyTarget == null ? s.name : `${s.name} (target ${money(s.monthlyTarget)} a month)`)).join(', ')],
  ]

  return (
    <main className="cp-page">
      <header className="cp-header">
        <h1>{account?.bankName || 'Billsr'}</h1>
        <button type="button" onClick={logout}>Sign out</button>
      </header>
      {!account ? (
        <section className="cp-card"><p>No account is available for this email. Please contact your bank.</p></section>
      ) : (
        <>
          {profile.accounts.length > 1 && (
            <label className="cp-card">Account
              <select value={account.id} onChange={(e) => setAccountId(e.target.value)}>
                {profile.accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} - {a.accountNo} - {a.shopName || a.name}</option>)}
              </select>
            </label>
          )}
          <section className="cp-card" aria-labelledby="cp-profile-title">
            <h2 id="cp-profile-title">{account.name}{!account.active && <span className="cp-muted"> (inactive)</span>}</h2>
            <dl className="cp-details">
              {details.filter(([, value]) => value).map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          </section>
          <Statement key={account.id} account={account} onExpired={signedOut} />
        </>
      )}
    </main>
  )
}
