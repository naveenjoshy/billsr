import { useEffect, useState } from 'react'
import './BankGovernancePage.css'
import BankShell from '../components/BankShell'
import { Loader } from '../components/Loader'
import { dateText, licenseLabels } from '../components/bankShellUtils'
import { useToast } from '../context/ToastContext'
import { getBankSettings, updateAgentDefaults } from '../services/bankService'

function AgentDefaultsForm({ defaults }) {
  const { toast } = useToast()
  const [limit, setLimit] = useState(defaults.cash_holding_limit ?? '')
  const [days, setDays] = useState(defaults.cash_holding_days ?? '')
  const [saving, setSaving] = useState(false)

  const save = async (event) => {
    event.preventDefault()
    setSaving(true)
    try {
      await updateAgentDefaults({ cash_holding_limit: Number(limit), cash_holding_days: Number(days) })
      toast.success('New agents will start with these limits.', 'Saved')
    } catch (error) {
      toast.error(error.message, 'Not Saved')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="bank-card governance-card" onSubmit={save}>
      <h2>Default limits for new agents</h2>
      <p>These fill in the Add Agent form. Existing agents keep their own limits.</p>
      <label>
        Cash holding limit (₹)
        <input type="number" min="0.01" max="100000000" step="0.01" required value={limit} onChange={(e) => setLimit(e.target.value)} />
      </label>
      <label>
        Cash holding days
        <input type="number" min="1" max="365" step="1" required value={days} onChange={(e) => setDays(e.target.value)} />
      </label>
      <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save defaults'}</button>
    </form>
  )
}

function LicenseCard({ bank }) {
  const rows = [
    ['Status', licenseLabels[bank.status]],
    ['Licence expires', dateText(bank.licenseExpiry)],
    ['Days left', Math.max(bank.daysLeft, 0)],
    ...(bank.graceEnd ? [['Grace period ends', dateText(bank.graceEnd)]] : []),
    ['Bank', bank.name],
    ['Address', bank.address],
    ['Phone', bank.phone],
    ['CEO', bank.ceo || '—'],
  ]
  return (
    <section className="bank-card governance-card">
      <h2>Licence and bank details</h2>
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p>To renew the licence or correct these details, contact your Billsr administrator. Change your own name, email or password from the account menu at the top right.</p>
    </section>
  )
}

export default function BankGovernancePage({ activeView, user, onUserUpdated, onLoggedOut, onNavigate }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    getBankSettings().then(setData).catch((err) => setError(err.message))
  }, [])

  return (
    <BankShell
      active={activeView}
      bank={data?.bank}
      designation={data?.bank?.designation}
      displayName={user?.name}
      onLoggedOut={onLoggedOut}
      onNavigate={onNavigate}
      onUserUpdated={onUserUpdated}
      user={user}
    >
      <main className="bank-main">
        <h1>{activeView === 'settings' ? 'Settings & License' : 'Compliance & Params'}</h1>
        {error && <p role="alert">{error}</p>}
        {!data && !error && <Loader />}
        {data && (activeView === 'settings' ? <LicenseCard bank={data.bank} /> : <AgentDefaultsForm defaults={data.agentDefaults} />)}
      </main>
    </BankShell>
  )
}
