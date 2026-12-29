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
      // Reused connections skip the connect and login, which take seconds on this server.
      pool: true,
      maxConnections: 3,
      // A hung mail server must fail while the person waiting can still be told.
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      // Also how long an idle pooled connection stays open.
      socketTimeout: 60000,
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
  password_reset: 'resetting your password',
  customer_login: 'signing in to view your statements',
}

/**
 * Send an Email OTP via GoDaddy Titan SMTP (or log to console in dev when SMTP credentials are absent).
 */
export async function sendEmailOtp({ to, code, purpose, ttlSeconds }) {
  const ttlMinutes = Math.max(1, Math.round(ttlSeconds / 60))
  const actionLabel = PURPOSE_LABELS[purpose] || 'email verification'

  const mailer = getTransporter()
  if (!mailer) {
    const allowDevLog = process.env.NODE_ENV === 'development' && process.env.OTP_DEV_LOG === 'true'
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

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Asks a bank to renew its app license before it expires. */
export async function sendLicenseRenewalReminder({ to, recipientName, bankName, expiryLabel }) {
  const lines = [
    `Hello ${recipientName || bankName},`,
    '',
    `The Billsr app license for ${bankName} expires on ${expiryLabel}.`,
    'Please renew it before that date, so your staff and agents can keep using the app without interruption.',
    'Contact your Billsr administrator to renew.',
  ]
  const mailer = getTransporter()
  if (!mailer) {
    if (process.env.NODE_ENV === 'development' && process.env.OTP_DEV_LOG === 'true') {
      console.log(`[MAIL DEV] License renewal reminder for ${to}: ${bankName}, expires ${expiryLabel}`)
      return { devMode: true }
    }
    throw new Error('Email service is not configured. Set SMTP_USER and SMTP_PASS.')
  }
  await mailer.transporter.sendMail({
    from: mailer.from,
    to,
    subject: `Billsr license renewal reminder — expires ${expiryLabel}`,
    text: lines.join('\n'),
  })
  return { devMode: false }
}

/**
 * Send onboarding confirmation email with application link (and credentials when applicable).
 */
export async function sendOnboardingConfirmationEmail({
  to,
  recipientName,
  roleLabel,
  userID,
  temporaryPassword,
  organizationName,
}) {
  if (!to) return { skipped: true }
  const appUrl = process.env.APP_URL || 'http://localhost:5173/'
  const hasCredentials = Boolean(userID && temporaryPassword)

  const mailer = getTransporter()
  if (!mailer) {
    const allowDevLog = process.env.NODE_ENV === 'development' && process.env.OTP_DEV_LOG === 'true'
    if (allowDevLog) {
      console.log(
        `[MAIL DEV] Onboarding confirmation for ${to} (${roleLabel}) -> app: ${appUrl}${hasCredentials ? `, userID: ${userID}` : ''}`,
      )
      return { devMode: true }
    }
    throw new Error('Email service is not configured. Set SMTP_USER and SMTP_PASS.')
  }

  const textLines = [
    `Hello ${recipientName || 'User'},`,
    '',
    `Your ${roleLabel} onboarding on Billsr${organizationName ? ` (${organizationName})` : ''} is complete.`,
    ...(hasCredentials
      ? [
          '',
          `Username: ${userID}`,
          `Temporary Password: ${temporaryPassword}`,
          'Please change your temporary password after your first sign-in.',
        ]
      : []),
    '',
    `Application Link: ${appUrl}`,
  ]

  const credentialsHtml = hasCredentials
    ? `
      <div style="margin: 16px 0; padding: 14px 16px; background: #f3f4f6; border-radius: 8px; font-size: 14px; color: #111827;">
        <div style="margin-bottom: 6px;"><strong>Username:</strong> <code>${escapeHtml(userID)}</code></div>
        <div><strong>Temporary Password:</strong> <code>${escapeHtml(temporaryPassword)}</code></div>
      </div>
      <p style="margin: 0 0 16px; font-size: 13px; color: #4b5563;">
        Please sign in and change your temporary password immediately.
      </p>
    `
    : ''

  await mailer.transporter.sendMail({
    from: mailer.from,
    to,
    subject: `Welcome to Billsr — ${roleLabel} Onboarding Confirmed`,
    text: textLines.join('\n'),
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 10px;">
        <h2 style="margin: 0 0 12px; font-size: 18px; color: #111827;">Welcome to Billsr</h2>
        <p style="margin: 0 0 14px; font-size: 14px; color: #374151;">
          Hello ${escapeHtml(recipientName || 'User')}, your ${escapeHtml(roleLabel)} onboarding${organizationName ? ` for <strong>${escapeHtml(organizationName)}</strong>` : ''} is confirmed.
        </p>
        ${credentialsHtml}
        <a href="${escapeHtml(appUrl)}" style="display: inline-block; padding: 10px 18px; background: #2563eb; color: #ffffff; text-decoration: none; border-radius: 6px; font-size: 14px; font-weight: 600;">
          Open Billsr Application
        </a>
        <p style="margin: 14px 0 0; font-size: 12px; color: #6b7280;">
          Application URL: <a href="${escapeHtml(appUrl)}" style="color: #2563eb;">${escapeHtml(appUrl)}</a>
        </p>
      </div>
    `,
  })

  return { devMode: false }
}
