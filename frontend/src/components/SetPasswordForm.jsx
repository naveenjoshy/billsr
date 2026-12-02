import { useState } from 'react'
import passwordIcon from '../assets/password-icon.svg'
import FormField from './FormField'
import PasswordRulesList from './PasswordRulesList'
import { isStrongPassword } from '../utils/passwordRules'

export default function SetPasswordForm({ user, onSubmit, onCancel }) {
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  const strong = isStrongPassword(newPassword)

  const handleSubmit = async (event) => {
    event.preventDefault()
    setStatusMessage('')
    if (!strong) {
      setStatusMessage('Password does not meet all the requirements.')
      return
    }
    if (newPassword !== confirmPassword) {
      setStatusMessage('Passwords do not match.')
      return
    }
    setIsSubmitting(true)
    try {
      await onSubmit(newPassword, confirmPassword)
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : 'Unable to set the password.')
      setIsSubmitting(false)
    }
  }

  return (
    <section className="login-card" aria-labelledby="portal-title">
      <header className="reset-header">
        <h1 id="portal-title">Set a New Password</h1>
        <p>
          Welcome{user?.name ? `, ${user.name}` : ''}. This is your first sign-in, so please
          replace the temporary password with a secure one.
        </p>
      </header>

      <form className="login-form reset-form" onSubmit={handleSubmit}>
        <FormField htmlFor="first-new-password" icon={passwordIcon} label="New password">
          <input
            autoComplete="new-password"
            disabled={isSubmitting}
            id="first-new-password"
            maxLength={72}
            onChange={(event) => setNewPassword(event.target.value)}
            required
            type="password"
            value={newPassword}
          />
        </FormField>
        <FormField htmlFor="first-confirm-password" icon={passwordIcon} label="Confirm password">
          <input
            autoComplete="new-password"
            disabled={isSubmitting}
            id="first-confirm-password"
            maxLength={72}
            onChange={(event) => setConfirmPassword(event.target.value)}
            required
            type="password"
            value={confirmPassword}
          />
        </FormField>

        <PasswordRulesList password={newPassword} />

        {statusMessage && (
          <p aria-live="polite" className="form-status reset-status">{statusMessage}</p>
        )}

        <button className="submit-button" disabled={isSubmitting} type="submit">
          <span>{isSubmitting ? 'Saving...' : 'Set password & continue'}</span>
        </button>
      </form>

      <div className="reset-footer">
        <button className="login-link-button" disabled={isSubmitting} onClick={onCancel} type="button">
          Cancel and sign out
        </button>
      </div>
    </section>
  )
}
