import nodemailer from 'nodemailer'

let cachedTransporter = null

function getSmtpConfig() {
  const host = process.env.SMTP_HOST || 'smtpout.secureserver.net'
  const port = Number(process.env.SMTP_PORT || 465)
  const secure = process.env.SMTP_SECURE !== undefined
    ? process.env.SMTP_SECURE === 'true'
    : port === 465
  const user = process.env.SMTP_USER || ''
  const pass = process.env.SMTP_PASS || ''
  const from = process.env.SMTP_FROM || user
  return { host, port, secure, user, pass, from }
}

function getTransporter() {
  const cfg = getSmtpConfig()
  if (!cfg.user || !cfg.pass) return null

  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
    })
  }
  return { transporter: cachedTransporter, from: cfg.from }
}

const PURPOSE_LABELS = {
  customer_onboard: 'customer onboarding',
  customer_email_change: 'updating a customer email address',
  bank_onboard: 'bank tenant onboarding',
  agent_onboard: 'agent onboarding',
  user_email_change: 'updating your account email address',
}

/**
 * Send an Email OTP via GoDaddy Titan SMTP (or log to console in dev when SMTP credentials are absent).
 */
export async function sendEmailOtp({ to, code, purpose, ttlSeconds }) {
  const ttlMinutes = Math.max(1, Math.round(ttlSeconds / 60))
  const actionLabel = PURPOSE_LABELS[purpose] || 'email verification'

  const mailer = getTransporter()
  if (!mailer) {
    const allowDevLog = process.env.OTP_DEV_LOG === 'true' || process.env.NODE_ENV !== 'production'
    if (allowDevLog) {
      console.log(`[OTP DEV] Email OTP for ${to} (${purpose}): ${code} (expires in ${ttlSeconds}s)`)
      return { devMode: true }
    }
    throw new Error('Email OTP service is not configured. Set SMTP_USER and SMTP_PASS.')
  }

  await mailer.transporter.sendMail({
    from: mailer.from,
    to,
    subject: 'Billsr Verification Code',
    text: `Your Billsr verification code for ${actionLabel} is ${code}. It expires in ${ttlMinutes} minute(s). Do not share this code with anyone.`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 10px;">
        <h2 style="margin: 0 0 12px; font-size: 18px; color: #111827;">Billsr Email Verification</h2>
        <p style="margin: 0 0 16px; font-size: 14px; color: #374151;">
          Use the code below to complete ${actionLabel}:
        </p>
        <div style="font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 20px; background: #f3f4f6; border-radius: 8px; text-align: center; color: #111827;">
          ${code}
        </div>
        <p style="margin: 16px 0 0; font-size: 12px; color: #6b7280;">
          This code expires in ${ttlMinutes} minute(s). If you did not request this, you can safely ignore this email.
        </p>
      </div>
    `,
  })

  return { devMode: false }
}
