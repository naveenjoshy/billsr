import { useEffect, useState } from 'react'
import emailIcon from '../assets/email-icon.svg'
import passwordIcon from '../assets/password-icon.svg'
import FormField from './FormField'
import PasswordRulesList from './PasswordRulesList'
import { isStrongPassword } from '../utils/passwordRules'

export default function PasswordResetForm({ onBack, onVerify, onReset }) {
  const [step, setStep] = useState('verify')
  const [email, setEmail] = useState('')
  const [otp, setOtp] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    if (cooldown <= 0) return undefined
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => clearTimeout(timer)
  }, [cooldown])

  const sendOtp = async () => {
    const res = await onVerify(email)
    setCooldown(res?.cooldownSeconds || 30)
    setStatusMessage(res?.message || `Verification OTP sent to ${email}.`)
    setStep('password')
  }

  const handleVerify = async (event) => {
    event.preventDefault()
    setIsSubmitting(true)
    setStatusMessage('')
    try {
      await sendOtp()
    } catch (error) {
      setStatusMessage(
        error instanceof Error ? error.message : 'Unable to send reset OTP.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleResend = async () => {
    if (cooldown > 0 || isSubmitting) return
    setIsSubmitting(true)
    setStatusMessage('')
    try {
      await sendOtp()
    } catch (error) {
      setStatusMessage(
        error instanceof Error ? error.message : 'Unable to resend reset OTP.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleReset = async (event) => {
    event.preventDefault()
    setStatusMessage('')

    if (!/^\d{6}$/.test(otp.trim())) {
      setStatusMessage('Enter the 6-digit OTP sent to your email.')
      return
    }

    if (!isStrongPassword(newPassword)) {
      setStatusMessage('Password does not meet all the requirements.')
      return
    }

    if (newPassword !== confirmPassword) {
      setStatusMessage('Passwords do not match.')
      return
    }

    setIsSubmitting(true)
    try {
      await onReset(email, otp.trim(), newPassword, confirmPassword)
      setStatusMessage('Password reset successfully. You can now sign in.')
      setOtp('')
      setNewPassword('')
      setConfirmPassword('')
      setStep('complete')
    } catch (error) {
      setStatusMessage(
        error instanceof Error ? error.message : 'Unable to reset the password.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <section className="login-card" aria-labelledby="portal-title">
      <header className="reset-header">
        <h1 id="portal-title">Reset Password</h1>
        <p>
          {step === 'verify'
            ? 'Enter your Email ID to receive a verification OTP.'
            : step === 'password'
              ? 'Enter the OTP sent to your email and choose a new password.'
              : 'Your password has been updated.'}
        </p>
      </header>

      {step === 'verify' && (
        <form className="login-form reset-form" onSubmit={handleVerify}>
          <FormField htmlFor="reset-email" icon={emailIcon} label="Email ID">
            <input
              autoComplete="email"
              disabled={isSubmitting}
              id="reset-email"
              name="email"
              onChange={(event) => setEmail(event.target.value)}
              placeholder="admin@example.com"
              required
              type="email"
              value={email}
            />
          </FormField>

          {statusMessage && (
            <p aria-live="polite" className="form-status reset-status">
              {statusMessage}
            </p>
          )}

          <button className="submit-button" disabled={isSubmitting} type="submit">
            <span>{isSubmitting ? 'Sending OTP...' : 'Reset password'}</span>
          </button>
        </form>
      )}

      {step === 'password' && (
        <form className="login-form reset-form" onSubmit={handleReset}>
          <p className="reset-verified-account">
            OTP sent to: <strong>{email}</strong>
          </p>

          <FormField htmlFor="reset-otp" label="Email OTP">
            <input
              autoComplete="one-time-code"
              disabled={isSubmitting}
              id="reset-otp"
              inputMode="numeric"
              maxLength={6}
              name="otp"
              onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="Enter 6-digit OTP"
              required
              type="text"
              value={otp}
            />
          </FormField>

          <FormField htmlFor="new-password" icon={passwordIcon} label="New password">
            <input
              autoComplete="new-password"
              disabled={isSubmitting}
              id="new-password"
              minLength={8}
              name="newPassword"
              onChange={(event) => setNewPassword(event.target.value)}
              required
              type="password"
              value={newPassword}
            />
          </FormField>

          <FormField
            htmlFor="confirm-password"
            icon={passwordIcon}
            label="Confirm password"
          >
            <input
              autoComplete="new-password"
              disabled={isSubmitting}
              id="confirm-password"
              minLength={8}
              name="confirmPassword"
              onChange={(event) => setConfirmPassword(event.target.value)}
              required
              type="password"
              value={confirmPassword}
            />
          </FormField>
          <PasswordRulesList password={newPassword} />

          {statusMessage && (
            <p aria-live="polite" className="form-status reset-status">
              {statusMessage}
            </p>
          )}

          <button className="submit-button" disabled={isSubmitting} type="submit">
            <span>{isSubmitting ? 'Updating...' : 'Set new password'}</span>
          </button>
        </form>
      )}

      {step === 'complete' && (
        <div className="login-form reset-form">
          <p aria-live="polite" className="form-status reset-status">
            {statusMessage}
          </p>
          <button
            className="submit-button"
            onClick={onBack}
            type="button"
          >
            <span>Back to login</span>
          </button>
        </div>
      )}

      {step !== 'complete' && (
        <div className="reset-footer">
          {step === 'password' && (
            <>
              <button
                className="login-link-button"
                disabled={isSubmitting || cooldown > 0}
                onClick={handleResend}
                type="button"
              >
                {cooldown > 0 ? `Resend OTP (${cooldown}s)` : 'Resend OTP'}
              </button>
              <button
                className="login-link-button"
                disabled={isSubmitting}
                onClick={() => {
                  setStep('verify')
                  setStatusMessage('')
                  setOtp('')
                  setNewPassword('')
                  setConfirmPassword('')
                }}
                type="button"
              >
                Change email
              </button>
            </>
          )}
          <button
            className="login-link-button"
            disabled={isSubmitting}
            onClick={onBack}
            type="button"
          >
            Back to login
          </button>
        </div>
      )}
    </section>
  )
}
