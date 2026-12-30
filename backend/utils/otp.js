import crypto from 'crypto'
import jwt from 'jsonwebtoken'

export const OTP_PURPOSES = [
  'customer_onboard',
  'customer_email_change',
  'bank_onboard',
  'agent_onboard',
  'user_email_change',
]
export const OTP_MAX_ATTEMPTS = 5

// Own key, so an email-verification token can never pass as a login token.
const otpTokenSecret = () => process.env.JWT_OTP_SECRET || `${process.env.JWT_SECRET}_otp`
export const OTP_RESEND_COOLDOWN_SECONDS = 30

export function getOtpTtlSeconds() {
  const raw = Number(process.env.OTP_TTL_SECONDS || 300)
  return Number.isFinite(raw) && raw >= 60 ? raw : 300
}

export function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : ''
}

export function isValidEmail(email) {
  const value = normalizeEmail(email)
  // Length first: the last pattern backtracks badly on very long input.
  // ASCII only: look-alike spellings of one mailbox would each get their own code limits.
  return value.length <= 254 && /^[\x21-\x7e]+$/.test(value) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

export function generateOtpCode() {
  return String(crypto.randomInt(100000, 1000000))
}

export function hashOtpCode({ code, target, purpose }) {
  return crypto
    .createHmac('sha256', process.env.OTP_SECRET)
    .update(`email:${purpose}:${normalizeEmail(target)}:${String(code).trim()}`)
    .digest('hex')
}

export function verifyOtpHash({ code, target, purpose, expectedHash }) {
  const candidate = hashOtpCode({ code, target, purpose })
  const a = Buffer.from(candidate, 'hex')
  const b = Buffer.from(String(expectedHash || ''), 'hex')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function issueEmailVerificationToken({ email, purpose, requestedBy }) {
  return jwt.sign(
    {
      type: 'email_otp_verified',
      target: normalizeEmail(email),
      purpose,
      sub: String(requestedBy),
    },
    otpTokenSecret(),
    { expiresIn: '15m' },
  )
}

export function verifyEmailVerificationToken(token, { email, purpose, requestedBy }) {
  if (typeof token !== 'string' || !token.trim()) return false
  try {
    const payload = jwt.verify(token, otpTokenSecret())
    return (
      payload?.type === 'email_otp_verified' &&
      payload?.target === normalizeEmail(email) &&
      payload?.purpose === purpose &&
      payload?.sub === String(requestedBy)
    )
  } catch {
    return false
  }
}
