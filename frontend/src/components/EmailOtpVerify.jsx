import { useEffect, useRef, useState } from 'react'
import { sendEmailOtp, verifyEmailOtp } from '../services/otpService'
import { useToast } from '../context/ToastContext'
import './EmailOtpVerify.css'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// The server trusts a verification for 15 minutes, so it is dropped here a minute earlier.
const VERIFIED_FOR_MS = 14 * 60 * 1000
// Kept outside the component: a form can hide this box and show it again while it keeps the token.
const verifiedTimes = new Map()

export default function EmailOtpVerify({
  email,
  purpose,
  verificationToken,
  onVerified,
}) {
  const { toast } = useToast()
  const [sentForEmail, setSentForEmail] = useState('')
  const [code, setCode] = useState('')
  const [sending, setSending] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const [errorState, setErrorState] = useState({ email: '', message: '' })

  const trimmedEmail = (email || '').trim().toLowerCase()
  const emailValid = EMAIL_RE.test(trimmedEmail)
  const otpSent = Boolean(trimmedEmail && sentForEmail === trimmedEmail)
  const error = errorState.email === trimmedEmail ? errorState.message : ''

  useEffect(() => {
    if (cooldown <= 0) return undefined
    const timer = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [cooldown])

  const onVerifiedRef = useRef(onVerified)
  useEffect(() => {
    onVerifiedRef.current = onVerified
  })

  useEffect(() => {
    if (!verificationToken) return undefined
    const since = verifiedTimes.get(verificationToken) ?? Date.now()
    // Compared with the clock each time: a sleeping phone pauses timers.
    const timer = setInterval(() => {
      if (Date.now() - since < VERIFIED_FOR_MS) return
      verifiedTimes.delete(verificationToken)
      setCode('')
      setErrorState({ email: trimmedEmail, message: 'The email check expired. Send a new code.' })
      onVerifiedRef.current('')
    }, 5000)
    return () => clearInterval(timer)
  }, [verificationToken, trimmedEmail])

  if (!trimmedEmail) return null

  const handleSend = async () => {
    if (!emailValid || sending || cooldown > 0) return
    setSending(true)
    setErrorState({ email: trimmedEmail, message: '' })
    try {
      const res = await sendEmailOtp(trimmedEmail, purpose)
      setSentForEmail(trimmedEmail)
      setCode('')
      setCooldown(res?.cooldownSeconds || 30)
      toast.success(
        res?.message || `Verification code sent to ${trimmedEmail}.`,
        'OTP Sent',
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send OTP.'
      setErrorState({ email: trimmedEmail, message: msg })
      toast.error(msg, 'OTP Error')
    } finally {
      setSending(false)
    }
  }

  const handleVerify = async () => {
    const cleanCode = code.trim()
    if (!/^\d{6}$/.test(cleanCode) || verifying) {
      setErrorState({ email: trimmedEmail, message: 'Enter the 6-digit OTP code.' })
      return
    }
    setVerifying(true)
    setErrorState({ email: trimmedEmail, message: '' })
    try {
      const res = await verifyEmailOtp(trimmedEmail, purpose, cleanCode)
      if (res?.verificationToken) {
        verifiedTimes.set(res.verificationToken, Date.now())
        onVerified(res.verificationToken)
        toast.success(`${trimmedEmail} verified.`, 'Email Verified')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid OTP code.'
      setErrorState({ email: trimmedEmail, message: msg })
    } finally {
      setVerifying(false)
    }
  }

  if (verificationToken) {
    return (
      <div className="email-otp-verify is-verified" role="status">
        <span className="email-otp-badge">Email verified</span>
      </div>
    )
  }

  return (
    <div className="email-otp-verify">
      <div className="email-otp-actions">
        <button
          type="button"
          className="email-otp-btn email-otp-btn-secondary"
          onClick={handleSend}
          disabled={!emailValid || sending || cooldown > 0}
        >
          {sending
            ? 'Sending...'
            : cooldown > 0
              ? `Resend OTP (${cooldown}s)`
              : otpSent
                ? 'Resend OTP'
                : 'Send Email OTP'}
        </button>

        {otpSent && (
          <div className="email-otp-code-row">
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => {
                setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                if (error) setErrorState({ email: trimmedEmail, message: '' })
              }}
              placeholder="6-digit OTP"
              aria-label="Email OTP code"
              className="email-otp-input"
            />
            <button
              type="button"
              className="email-otp-btn email-otp-btn-primary"
              onClick={handleVerify}
              disabled={verifying || code.length !== 6}
            >
              {verifying ? 'Verifying...' : 'Verify'}
            </button>
          </div>
        )}
      </div>
      {error && <span className="email-otp-error">{error}</span>}
    </div>
  )
}
