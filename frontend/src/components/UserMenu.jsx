import { useEffect, useRef, useState } from 'react'
import { logoutUser, updateProfile } from '../services/authService'
import { createAgentTransaction } from '../services/agentService'
import { syncOfflineTransactions } from '../utils/offlineCollections'
import { useToast } from '../context/ToastContext'
import { validateEmail, validateName } from '../utils/validators'
import { useTheme } from '../context/ThemeContext'
import EmailOtpVerify from './EmailOtpVerify'
import './UserMenu.css'
import PasswordInput from './PasswordInput'

function EditProfileModal({ user, onClose, onSaved }) {
  const [form, setForm] = useState({
    name: user.name ?? '',
    email: user.email ?? '',
    phone: user.phone ?? '',
    address: user.address ?? '',
    bankName: user.bankName ?? '',
    agentIdType: user.agentIdType ?? '',
    agentIdNumber: user.agentIdNumber ?? '',
    currentPassword: '',
  })
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [emailVerificationToken, setEmailVerificationToken] = useState('')
  const emailChanged = form.email.trim().toLowerCase() !== (user.email ?? '').toLowerCase()
  const isAgent = user.role === 'Agent'
  const isBank = user.role === 'Bank'
  const hasChanges =
    form.name.trim() !== (user.name ?? '').trim() ||
    emailChanged ||
    ((isAgent || isBank) &&
      (form.phone.trim() !== (user.phone ?? '').trim() ||
        form.address.trim() !== (user.address ?? '').trim())) ||
    (isBank && form.bankName.trim() !== (user.bankName ?? '').trim()) ||
    (isAgent &&
      (form.agentIdType.trim() !== (user.agentIdType ?? '').trim() ||
        form.agentIdNumber.trim() !== (user.agentIdNumber ?? '').trim()))

  const validateForm = (currentForm) => {
    const found = {}
    const nameErr = validateName(currentForm.name, 'Name')
    if (nameErr) found['profile.name'] = nameErr

    const emailErr = validateEmail(currentForm.email)
    if (emailErr) found['profile.email'] = emailErr

    if ((isAgent || isBank) && currentForm.phone.trim()) {
      const digits = currentForm.phone.replace(/\D/g, '')
      const tenDigits = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits
      if (!/^[6-9]\d{9}$/.test(tenDigits)) {
        found['profile.phone'] = 'Phone number must be a valid 10-digit mobile number'
      }
    }

    const isEmailChanged = currentForm.email.trim().toLowerCase() !== (user.email ?? '').toLowerCase()
    if (isEmailChanged && !currentForm.currentPassword) {
      found['profile.currentPassword'] = 'Current password is required'
    }
    return found
  }

  const set = (key) => (event) => {
    const { value } = event.target
    if (key === 'email' && emailVerificationToken) {
      setEmailVerificationToken('')
    }
    const updated = { ...form, [key]: value }
    setForm(updated)

    const errorKey = `profile.${key}`
    if (Object.keys(errors).length > 0) {
      const fieldErrors = validateForm(updated)
      setErrors((current) => {
        const next = { ...current }
        if (fieldErrors[errorKey]) {
          next[errorKey] = fieldErrors[errorKey]
        } else {
          delete next[errorKey]
        }
        return next
      })
      if (formError) setFormError('')
    }
  }

  const handleBlur = (key) => () => {
    const errorKey = `profile.${key}`
    const val = String(form[key] ?? '').trim()
    if (val !== '') {
      const fieldErrors = validateForm(form)
      if (fieldErrors[errorKey]) {
        setErrors((current) => ({ ...current, [errorKey]: fieldErrors[errorKey] }))
      }
    }
  }

  const submit = async (event) => {
    event.preventDefault()
    const found = validateForm(form)
    if (!found['profile.email'] && !emailVerificationToken) {
      found['profile.email'] = 'Please verify your email address with OTP before saving'
    }
    setErrors(found)
    setFormError('')
    if (Object.keys(found).length) return

    setSaving(true)
    try {
      const payload = {
        name: form.name,
        email: form.email,
        emailVerificationToken,
      }
      if (isAgent) {
        if (form.phone.trim()) payload.phone = form.phone.trim()
        if (form.address.trim()) payload.address = form.address.trim()
        payload.agentIdType = form.agentIdType.trim()
        payload.agentIdNumber = form.agentIdNumber.trim()
      } else if (isBank) {
        if (form.bankName.trim()) payload.bankName = form.bankName.trim()
        if (form.phone.trim()) payload.phone = form.phone.trim()
        if (form.address.trim()) payload.address = form.address.trim()
      }
      if (emailChanged) {
        payload.currentPassword = form.currentPassword
      }
      const res = await updateProfile(payload)
      onSaved(res.user, res)
    } catch (error) {
      setErrors(error.fieldErrors ?? {})
      setFormError(error.message)
    } finally {
      setSaving(false)
    }
  }

  const field = (key, label, props = {}) => {
    const Input = props.type === 'password' ? PasswordInput : 'input'
    return (
      <label className="um-field">
        <span>{label}</span>
        <Input
          aria-invalid={Boolean(errors[`profile.${key}`])}
          onChange={set(key)}
          onBlur={handleBlur(key)}
          value={form[key]}
          {...props}
        />
        {errors[`profile.${key}`] && <small role="alert">{errors[`profile.${key}`]}</small>}
      </label>
    )
  }

  return (
    <div className="um-backdrop" role="presentation">
      <form aria-labelledby="um-edit-title" aria-modal="true" className="um-modal" noValidate onSubmit={submit} role="dialog">
        <h2 id="um-edit-title">Edit user details</h2>
        {isAgent && user.pendingUpdate && (
          <p className="um-pending-note" role="status">
            Pending bank approval for your previous profile update request.
          </p>
        )}
        <label className="um-field">
          <span>User ID</span>
          <input disabled value={user.userID ?? ''} />
        </label>
        <label className="um-field">
          <span>Role</span>
          <input disabled value={user.role ?? ''} />
        </label>
        {isBank && field('bankName', 'Bank Name', { maxLength: 160 })}
        {field('name', 'Name', { maxLength: 120 })}
        {field('email', 'Email', { type: 'email', maxLength: 254, autoComplete: 'off' })}
        {(isAgent || isBank) && field('phone', 'Phone Number', { type: 'tel', maxLength: 16 })}
        {(isAgent || isBank) && field('address', 'Address', { maxLength: 250 })}
        {isAgent && field('agentIdType', 'ID Type', { maxLength: 40 })}
        {isAgent && field('agentIdNumber', 'ID Number', { maxLength: 60 })}
        {hasChanges ? (
          <EmailOtpVerify
            email={form.email}
            purpose="user_email_change"
            verificationToken={emailVerificationToken}
            onVerified={(token) => {
              setEmailVerificationToken(token)
              setErrors((prev) => {
                if (!prev['profile.email']) return prev
                const next = { ...prev }
                delete next['profile.email']
                return next
              })
            }}
          />
        ) : (
          <p className="um-pending-note" role="status">
            No changes made yet. Update any field above to verify via Email OTP and save.
          </p>
        )}
        {emailChanged &&
          field('currentPassword', 'Current password (required to change email)', {
            type: 'password',
            autoComplete: 'current-password',
          })}
        {formError && <p className="um-error" role="alert">{formError}</p>}
        <div className="um-actions">
          <button className="um-cancel" disabled={saving} onClick={onClose} type="button">Cancel</button>
          <button
            className="um-save"
            disabled={saving || !hasChanges || !emailVerificationToken}
            title={
              !hasChanges
                ? 'Make a change before saving'
                : !emailVerificationToken
                  ? 'Complete Email OTP verification to enable saving'
                  : undefined
            }
            type="submit"
          >
            {saving ? 'Saving…' : isAgent ? 'Submit for approval' : 'Save changes'}
          </button>
        </div>
      </form>
    </div>
  )
}

export default function UserMenu({ user, title, subtitle, onUserUpdated, onLoggedOut, className = '' }) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const rootRef = useRef(null)
  const { theme, toggleTheme } = useTheme()
  const { toast } = useToast()

  const handleThemeToggle = () => {
    toggleTheme()
  }

  useEffect(() => {
    if (!open) return undefined
    const close = (event) => {
      if (event.type === 'keydown' ? event.key === 'Escape' : !rootRef.current?.contains(event.target)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  const logout = async () => {
    try {
      // Upload saved offline collections while the session is still valid.
      const { remainingCount = 0 } = await syncOfflineTransactions(user, createAgentTransaction)
      if (remainingCount > 0) {
        toast.warning(
          `${remainingCount} offline collection${remainingCount > 1 ? 's' : ''} not uploaded yet. They will upload the next time you log in on this phone.`,
          'Not Uploaded',
          8000,
        )
      }
      await logoutUser()
      onLoggedOut()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <div className={`um-root ${className}`} ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        className="um-trigger"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <span className="um-trigger-text">
          <strong>{title}</strong>
          <span>{subtitle}</span>
        </span>
        <span aria-hidden="true" className="um-caret">▾</span>
      </button>

      {open && (
        <div className="um-menu" role="menu">
          <div className="um-menu-head">
            <strong>{user.name}</strong>
            <span>{user.email}</span>
          </div>
          <button
            onClick={() => {
              setOpen(false)
              setEditing(true)
            }}
            role="menuitem"
            type="button"
          >
            Edit user details
          </button>
          <button
            className="um-theme-toggle"
            onClick={handleThemeToggle}
            role="menuitem"
            type="button"
            title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} mode`}
          >
            <span className="um-theme-label">
              {theme === 'dark' ? (
                <>
                  <svg viewBox="0 0 20 20" fill="currentColor" className="um-theme-svg">
                    <path d="M17.293 13.293A8 8 0 016.707 2.707a8.001 8.001 0 1010.586 10.586z" />
                  </svg>
                  <span>Dark Mode</span>
                </>
              ) : (
                <>
                  <svg viewBox="0 0 20 20" fill="currentColor" className="um-theme-svg">
                    <path
                      fillRule="evenodd"
                      d="M10 2a1 1 0 011 1v1a1 1 0 11-2 0V3a1 1 0 011-1zm4 8a4 4 0 11-8 0 4 4 0 018 0zm-.464 4.95l.707.707a1 1 0 001.414-1.414l-.707-.707a1 1 0 00-1.414 1.414zm2.12-10.607a1 1 0 010 1.414l-.706.707a1 1 0 11-1.414-1.414l.707-.707a1 1 0 011.414 0zM17 11a1 1 0 100-2h-1a1 1 0 100 2h1zm-7 4a1 1 0 011 1v1a1 1 0 11-2 0v-1a1 1 0 011-1zM5.05 6.464A1 1 0 106.465 5.05l-.708-.707a1 1 0 00-1.414 1.414l.707.707zm1.414 8.486l-.707.707a1 1 0 01-1.414-1.414l.707-.707a1 1 0 011.414 1.414zM4 11a1 1 0 100-2H3a1 1 0 000 2h1z"
                      clipRule="evenodd"
                    />
                  </svg>
                  <span>Light Mode</span>
                </>
              )}
            </span>
            <span className={`um-switch-pill ${theme === 'dark' ? 'is-active' : ''}`}>
              <span className="um-switch-thumb" />
            </span>
          </button>
          <button className="um-logout" onClick={logout} role="menuitem" type="button">Log out</button>
          {error && <p className="um-error" role="alert">{error}</p>}
        </div>
      )}

      {editing && (
        <EditProfileModal
          onClose={() => setEditing(false)}
          onSaved={(updated) => {
            setEditing(false)
            onUserUpdated(updated)
          }}
          user={user}
        />
      )}
    </div>
  )
}
