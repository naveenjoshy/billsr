import bcrypt from 'bcryptjs'
import crypto from 'node:crypto'
import jwt from 'jsonwebtoken'
import { Buffer } from 'node:buffer'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { Bank } from '../models/Bank.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { Session, SESSION_COOKIE_OPTS, SESSION_INACTIVITY_MS } from '../models/Session.js'
import { User } from '../models/User.js'
import { fieldFromSchema, NAME, USER_ID, validateEmailFormat, validateSection } from '../middleware/validate.js'
import { sendEmailOtp } from '../utils/mailer.js'
import { escapeRegex } from '../utils/regex.js'
import {
  OTP_RESEND_COOLDOWN_SECONDS,
  generateOtpCode,
  getOtpTtlSeconds,
  hashOtpCode,
  isValidEmail,
  normalizeEmail,
  verifyEmailVerificationToken,
  verifyOtpHash,
} from '../utils/otp.js'

const ACCESS_COOKIE = 'accessToken'
const REFRESH_COOKIE = 'refreshToken'
const REFRESH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
// Valid 60-char bcrypt hash used when no user matches so login timing stays uniform.
const DUMMY_PASSWORD_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy'
const MAX_FAILED_LOGINS = 5
// Looser limit per account across all IP addresses: stops guessing spread over many addresses, but a
// lockout from one address alone still needs many more failures.
const MAX_FAILED_LOGINS_PER_ACCOUNT = 20
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000
// Failed attempts per key (login or password reset, keyed by client IP and identifier), so one attacker
// cannot lock a user out for everyone else. In memory: safe only because the README requires one backend process.
const failedAttempts = new Map()
const isLocked = (key, max = MAX_FAILED_LOGINS) => {
  const entry = failedAttempts.get(key)
  return Boolean(entry && entry.count >= max && entry.until > Date.now())
}
let lastSweep = 0
const recordFailure = (key) => {
  const now = Date.now()
  let entry = failedAttempts.get(key)
  if (!entry || entry.until <= now) entry = { count: 0, until: 0 }
  entry.count += 1
  entry.until = now + LOGIN_LOCKOUT_MS
  failedAttempts.set(key, entry)
  // shortcut: expired entries are swept at most once a minute and only past 10,000 keys; raise the cap if many IPs fail at once
  if (failedAttempts.size > 10000 && now - lastSweep > 60 * 1000) {
    lastSweep = now
    for (const [k, v] of failedAttempts) if (v.until <= now) failedAttempts.delete(k)
  }
  return entry.count
}

const cookieBaseOpts = SESSION_COOKIE_OPTS

const getRefreshSecret = () =>
  process.env.JWT_REFRESH_SECRET || `${process.env.JWT_SECRET}_refresh`

async function findActiveUserByEmail(email) {
  return User.findOne({
    $expr: {
      $and: [
        {
          $eq: [
            {
              $toLower: {
                $trim: { input: { $ifNull: ['$email', ''] } },
              },
            },
            normalizeEmail(email),
          ],
        },
        { $ne: ['$is_active', false] },
      ],
    },
  })
}

function extractSessionIdFromReq(req) {
  const access = req.cookies?.[ACCESS_COOKIE]
  if (access) {
    try {
      const payload = jwt.verify(access, process.env.JWT_SECRET)
      if (payload?.sid) return payload.sid
    } catch { /* ignore invalid/expired cookie */ }
  }
  const refresh = req.cookies?.[REFRESH_COOKIE]
  if (refresh) {
    try {
      const payload = jwt.verify(refresh, getRefreshSecret())
      if (payload?.sid) return payload.sid
    } catch { /* ignore invalid/expired cookie */ }
  }
  return null
}

// Renewal keeps the old session briefly, so a second tab renewing at the same moment still succeeds.
const RENEWAL_GRACE_MS = 30 * 1000

async function createFreshSession(userId, oldSid = null, graceMs = 0) {
  if (oldSid && graceMs) {
    // Only the first renewal starts the window; repeats must not extend it.
    await Session.updateOne(
      { session_id: oldSid, superseded: { $ne: true } },
      { $set: { expires_at: new Date(Date.now() + graceMs), superseded: true } },
    )
  } else if (oldSid) {
    await Session.deleteOne({ session_id: oldSid })
  }
  const sid = crypto.randomBytes(32).toString('hex')
  const now = new Date()
  await Session.create({
    session_id: sid,
    user_id: userId,
    last_activity_at: now,
    expires_at: new Date(now.getTime() + SESSION_INACTIVITY_MS),
  })
  return sid
}

function issueTokens(res, user, { sid, pending = false } = {}) {
  const userId = user._id ? String(user._id) : user.id
  const accessPayload = {
    sub: userId,
    role: user.role,
    sid,
    ...(pending ? { pwdPending: true } : {}),
  }

  const accessToken = jwt.sign(accessPayload, process.env.JWT_SECRET, {
    expiresIn: '10m',
  })

  // Issue refresh token only if user does not require initial password change
  let refreshToken = null
  if (!pending) {
    const refreshPayload = { sub: userId, role: user.role, sid }
    refreshToken = jwt.sign(refreshPayload, getRefreshSecret(), { expiresIn: '7d' })
  }

  // Set cookies
  res.cookie(ACCESS_COOKIE, accessToken, {
    ...cookieBaseOpts,
    maxAge: SESSION_INACTIVITY_MS,
  })

  if (refreshToken) {
    res.cookie(REFRESH_COOKIE, refreshToken, {
      ...cookieBaseOpts,
      maxAge: REFRESH_COOKIE_MAX_AGE_MS,
    })
  } else {
    res.clearCookie(REFRESH_COOKIE, cookieBaseOpts)
  }

  return { accessToken, refreshToken }
}

const publicUser = (user, extra = {}) => ({
  id: user._id ? String(user._id) : user.id,
  userID: user.userID,
  name: user.name,
  email: user.email,
  role: user.role,
  ...extra,
})

async function loadRoleDetails(user) {
  if (user.role === 'Agent') {
    const agent = await Agent.findOne({ user_id: user._id })
      .select('phone_no address agent_id_type agent_id_number pending_update')
      .lean()
    if (!agent) return {}
    return {
      phone: agent.phone_no ?? '',
      address: agent.address ?? '',
      agentIdType: agent.agent_id_type ?? '',
      agentIdNumber: agent.agent_id_number ?? '',
      pendingUpdate: agent.pending_update?.requested_at ? agent.pending_update : null,
    }
  }
  if (user.role === 'Bank') {
    const bank = await Bank.findOne({ user_id: user._id })
      .select('bank_name contact_number address')
      .lean()
    if (!bank) return {}
    return {
      bankName: bank.bank_name ?? '',
      phone: bank.contact_number ?? '',
      address: bank.address ?? '',
    }
  }
  return {}
}

function passwordStrengthError(password) {
  if (typeof password !== 'string') return 'Password is required.'
  if (password.length < 8) return 'Password must be at least 8 characters.'
  if (Buffer.byteLength(password, 'utf8') > 72) return 'Password must be at most 72 bytes.'
  if (!/[A-Z]/.test(password)) return 'Password must include a capital letter.'
  if (!/[a-z]/.test(password)) return 'Password must include a small letter.'
  if (!/[0-9]/.test(password)) return 'Password must include a number.'
  if (!/[^A-Za-z0-9\s]/.test(password)) return 'Password must include a symbol.'
  if (/\s/.test(password)) return 'Password must not contain spaces.'
  return null
}

export async function login(req, res) {
  const { email, username, password } = req.body ?? {}
  const identifier = (typeof email === 'string' ? email : typeof username === 'string' ? username : '').trim()
  if (!identifier || typeof password !== 'string') {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.REQUIRED_CREDENTIALS })
  }

  const failureKey = `login|${req.ip}|${identifier.toLowerCase()}`
  const accountKey = `login|account|${identifier.toLowerCase()}`
  if (isLocked(failureKey) || isLocked(accountKey, MAX_FAILED_LOGINS_PER_ACCOUNT)) {
    return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
      message: 'Too many failed login attempts. Please try again later.',
    })
  }

  const user = await User.findOne({
    $or: [
      { email: identifier.toLowerCase() },
      { userID: new RegExp(`^${escapeRegex(identifier)}$`, 'i') },
    ],
  })
  const hashMatches = await bcrypt.compare(password, user?.password_hash || DUMMY_PASSWORD_HASH)
  const ok = Boolean(user && user.is_active && hashMatches)
  if (!ok) {
    const ipFailures = recordFailure(failureKey)
    const accountFailures = recordFailure(accountKey)
    if (ipFailures >= MAX_FAILED_LOGINS || accountFailures >= MAX_FAILED_LOGINS_PER_ACCOUNT) {
      return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
        message: 'Too many failed login attempts. Please try again later.',
      })
    }
    return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.INVALID_CREDENTIALS })
  }

  failedAttempts.delete(failureKey)
  failedAttempts.delete(accountKey)
  const oldSid = extractSessionIdFromReq(req)

  if (!user.first_login_at) {
    await user.save()
    const sid = await createFreshSession(user._id, oldSid)
    issueTokens(res, user, { sid, pending: true })
    return res.json({ user: publicUser(user, { mustChangePassword: true }) })
  }

  user.last_login_at = new Date()
  await user.save()
  const sid = await createFreshSession(user._id, oldSid)
  issueTokens(res, user, { sid })
  res.json({ user: publicUser(user) })
}

export async function refreshToken(req, res) {
  try {
    const rawRefreshToken = req.cookies?.[REFRESH_COOKIE] || req.body?.refreshToken
    if (!rawRefreshToken) {
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.REFRESH_TOKEN_REQUIRED })
    }

    let payload
    try {
      payload = jwt.verify(rawRefreshToken, getRefreshSecret())
    } catch {
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.REFRESH_TOKEN_INVALID })
    }

    if (!payload?.sid) {
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.REFRESH_TOKEN_INVALID })
    }

    const activeSession = await Session.findOne({
      session_id: payload.sid,
      user_id: payload.sub,
      expires_at: { $gt: new Date() },
    }).lean()
    if (!activeSession) {
      res.clearCookie(ACCESS_COOKIE, cookieBaseOpts)
      res.clearCookie(REFRESH_COOKIE, cookieBaseOpts)
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.REFRESH_TOKEN_INVALID })
    }

    const user = await User.findById(payload.sub).select('userID name email role is_active')
    if (!user || !user.is_active) {
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
    }

    const sid = await createFreshSession(user._id, payload.sid, RENEWAL_GRACE_MS)
    issueTokens(res, user, { sid })
    res.json({ ok: true, user: publicUser(user) })
  } catch (error) {
    console.error('Refresh token error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.GENERAL.SERVER_ERROR })
  }
}

export async function setFirstPassword(req, res) {
  try {
    const { newPassword, confirmPassword } = req.body ?? {}
    if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.NEW_PASSWORD_REQUIRED })
    }
    if (newPassword !== confirmPassword) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.PASSWORDS_DO_NOT_MATCH })
    }
    const weakness = passwordStrengthError(newPassword)
    if (weakness) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: weakness })

    const user = await User.findById(req.auth.sub)
    if (!user || !user.is_active) {
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
    }
    if (user.first_login_at) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.AUTH.PASSWORD_ALREADY_SET })
    }
    if (await bcrypt.compare(newPassword, user.password_hash)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.PASSWORD_DIFF_TEMP })
    }

    const now = new Date()
    user.password_hash = await bcrypt.hash(newPassword, 12)
    user.first_login_at = now
    user.last_login_at = now
    user.set('audit_trail.modified_at', now)
    // Only the event is logged: never the password or its hash.
    const bankId = (await Agent.findOne({ user_id: user._id }).select('bank_id').lean())?.bank_id ?? null
    await withAuditTransaction(async (session) => {
      await user.save({ session })
      if (user.role === 'Agent') {
        await Agent.updateOne(
          { user_id: user._id },
          { password_reset_flag: false, last_password_change_date: now },
          { session },
        )
      }
      await AuditLog.create([{
        bank_id: bankId,
        collection_name: 'users',
        document_id: user._id,
        description: `Password set on first login for ${user.userID}`,
        changed_field: 'password',
        updated_by: user._id,
      }], { session })
    })

    const sid = await createFreshSession(user._id, req.auth.sid)
    issueTokens(res, user, { sid })
    res.json({ user: publicUser(user) })
  } catch (error) {
    console.error('Set first password error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.GENERAL.SERVER_ERROR })
  }
}

export async function me(req, res) {
  const user = await User.findById(req.auth.sub).select('userID name email role is_active')
  if (!user || !user.is_active) {
    return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
  }
  const roleDetails = await loadRoleDetails(user)
  res.json({
    user: publicUser(user, {
      ...roleDetails,
      ...(req.auth.pwdPending ? { mustChangePassword: true } : {}),
    }),
  })
}

export async function sendPasswordResetOtp(req, res) {
  try {
    const target = normalizeEmail(req.body?.email)
    if (!target || !isValidEmail(target)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }

    const ttlSeconds = getOtpTtlSeconds()
    const user = await findActiveUserByEmail(target)
    if (!user) {
      return res.status(HTTP_STATUS.OK).json({
        message: 'If an active account exists for that email, a verification OTP has been sent.',
        expiresInSeconds: ttlSeconds,
        cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      })
    }

    const existing = await OtpChallenge.findOne({
      target,
      purpose: 'password_reset',
    })
      .sort({ created_at: -1 })
      .lean()

    if (existing) {
      const elapsedSec = Math.floor((Date.now() - new Date(existing.created_at).getTime()) / 1000)
      if (elapsedSec < OTP_RESEND_COOLDOWN_SECONDS) {
        const waitSec = OTP_RESEND_COOLDOWN_SECONDS - elapsedSec
        return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
          message: `Please wait ${waitSec}s before requesting another OTP.`,
          retryAfterSeconds: waitSec,
        })
      }
    }

    const code = generateOtpCode()
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000)

    await OtpChallenge.deleteMany({
      target,
      purpose: 'password_reset',
    })

    const challenge = await OtpChallenge.create({
      channel: 'email',
      target,
      purpose: 'password_reset',
      code_hash: hashOtpCode({ code, target, purpose: 'password_reset' }),
      requested_by: user._id,
      expires_at: expiresAt,
    })

    sendEmailOtp({ to: target, code, purpose: 'password_reset', ttlSeconds }).catch((err) => {
      console.error('Password reset OTP email error:', err)
      return OtpChallenge.deleteOne({ _id: challenge._id }).catch(() => null)
    })

    return res.status(HTTP_STATUS.OK).json({
      message: 'If an active account exists for that email, a verification OTP has been sent.',
      expiresInSeconds: ttlSeconds,
      cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    })
  } catch (error) {
    console.error('Password reset OTP send error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to send password reset OTP.' })
  }
}

export async function resetPassword(req, res) {
  try {
    const target = normalizeEmail(req.body?.email)
    const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : ''
    const { newPassword, confirmPassword } = req.body ?? {}

    if (!target || !isValidEmail(target)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
    if (!/^\d{6}$/.test(otp)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Enter the 6-digit OTP sent to your email.' })
    }
    if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.NEW_PASSWORD_REQUIRED })
    }
    if (newPassword !== confirmPassword) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.PASSWORDS_DO_NOT_MATCH })
    }
    const weakness = passwordStrengthError(newPassword)
    if (weakness) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: weakness })
    }

    const failureKey = `reset|${req.ip}|${target}`
    if (isLocked(failureKey)) {
      return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
        message: 'Too many failed OTP attempts. Please try again later.',
      })
    }
    // Counted before any await, so parallel guesses cannot slip past the limit.
    recordFailure(failureKey)

    const user = await findActiveUserByEmail(target)
    const challenge = user
      ? await OtpChallenge.findOne({
          target,
          purpose: 'password_reset',
          expires_at: { $gt: new Date() },
        }).sort({ created_at: -1 })
      : null

    if (!user || !challenge) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid or expired OTP.' })
    }

    const valid = verifyOtpHash({
      code: otp,
      target,
      purpose: 'password_reset',
      expectedHash: challenge.code_hash,
    })
    if (!valid) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid OTP.' })
    }

    failedAttempts.delete(failureKey)
    await OtpChallenge.deleteOne({ _id: challenge._id })

    user.password_hash = await bcrypt.hash(newPassword, 12)
    user.set('audit_trail.modified_at', new Date())
    // Only the event is logged: never the password or its hash.
    const bankId = (await Agent.findOne({ user_id: user._id }).select('bank_id').lean())?.bank_id ?? null
    await withAuditTransaction(async (session) => {
      await user.save({ session })
      await AuditLog.create([{
        bank_id: bankId,
        collection_name: 'users',
        document_id: user._id,
        description: `Password reset with email OTP for ${user.userID}`,
        changed_field: 'password',
        updated_by: user._id,
      }], { session })
      // Revoke every login in the same transaction, so a failure leaves the old password and old logins as they were.
      await Session.deleteMany({ user_id: user._id }, { session })
    })

    return res.status(HTTP_STATUS.OK).json({ message: MESSAGES.AUTH.PASSWORD_RESET_SUCCESS })
  } catch (error) {
    console.error('Reset password error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to reset password.' })
  }
}

const profileSpec = {
  name: fieldFromSchema(User, 'name', {
    label: 'Name',
    min: 2,
    max: 120,
    validate: (val) => {
      if (/\d/.test(val)) throw new Error('Name cannot contain numbers')
      if (!NAME.test(val)) throw new Error('Name may only contain letters, spaces, hyphens, and apostrophes')
    },
  }),
  email: fieldFromSchema(User, 'email', {
    label: 'Email',
    max: 254,
    validate: (val) => {
      validateEmailFormat(val)
    },
  }),
}

export async function updateProfile(req, res) {
  try {
    const {
      currentPassword,
      emailVerificationToken,
      phone,
      address,
      bankName,
      agentIdType,
      agentIdNumber,
      ...rest
    } = req.body ?? {}
    const { errors, output } = validateSection(rest, profileSpec, 'profile')
    if (Object.keys(errors).length) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.GENERAL.VALIDATION_ERROR, errors })
    }

    const user = await User.findById(req.auth.sub)
    if (!user || !user.is_active) {
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
    }

    // Email OTP is mandatory for every profile save.
    if (
      !verifyEmailVerificationToken(emailVerificationToken, {
        email: output.email,
        purpose: 'user_email_change',
        requestedBy: req.auth.sub,
      })
    ) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Email verification via OTP is required to save changes.',
        errors: { 'profile.email': 'Email verification via OTP is required' },
      })
    }

    const emailChanged = output.email !== user.email
    if (emailChanged) {
      const valid =
        typeof currentPassword === 'string' &&
        (await bcrypt.compare(currentPassword, user.password_hash))
      if (!valid) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          message: 'Current password is required to change your email',
          errors: { 'profile.currentPassword': 'Current password is incorrect' },
        })
      }
      const clash = await User.findOne({ email: output.email, _id: { $ne: user._id } }).lean()
      if (clash) {
        return res.status(HTTP_STATUS.CONFLICT).json({
          message: MESSAGES.BANK.EMAIL_IN_USE,
          errors: { 'profile.email': MESSAGES.BANK.EMAIL_IN_USE },
        })
      }
    }

    const cleanPhone = typeof phone === 'string' ? phone.trim() : undefined
    const cleanAddress = typeof address === 'string' ? address.trim() : undefined
    const cleanBankName = typeof bankName === 'string' ? bankName.trim() : undefined
    const cleanIdType = typeof agentIdType === 'string' ? agentIdType.trim() : undefined
    const cleanIdNumber = typeof agentIdNumber === 'string' ? agentIdNumber.trim() : undefined

    if (cleanPhone !== undefined && cleanPhone !== '') {
      const digits = cleanPhone.replace(/\D/g, '')
      const tenDigits = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits
      if (!/^[6-9]\d{9}$/.test(tenDigits)) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          message: MESSAGES.GENERAL.VALIDATION_ERROR,
          errors: { 'profile.phone': 'Phone number must be a valid 10-digit mobile number' },
        })
      }
    }

    if (user.role === 'Agent') {
      const agent = await Agent.findOne({ user_id: user._id })
      if (!agent) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Agent profile not found.' })
      }
      const pendingUpdate = {
        name: output.name,
        email: output.email,
        phone_no: cleanPhone || agent.phone_no,
        address: cleanAddress || agent.address,
        agent_id_type: cleanIdType !== undefined ? cleanIdType : (agent.agent_id_type ?? ''),
        agent_id_number: cleanIdNumber !== undefined ? cleanIdNumber : (agent.agent_id_number ?? ''),
        requested_at: new Date(),
      }
      agent.pending_update = pendingUpdate
      agent.set('audit_trail.modified_at', new Date())
      agent.set('audit_trail.modified_by', user._id)
      await withAuditTransaction(async (session) => {
        await agent.save({ session })
        await AuditLog.create([{
          bank_id: agent.bank_id,
          collection_name: 'agents',
          document_id: agent._id,
          description: `Agent ${user.name} (${user.userID}) requested profile changes - Awaiting Bank Approval`,
          changed_field: 'pending_update',
          previous_value: {
            name: user.name,
            email: user.email,
            phone_no: agent.phone_no,
            address: agent.address,
            agent_id_type: agent.agent_id_type ?? '',
            agent_id_number: agent.agent_id_number ?? '',
          },
          new_value: pendingUpdate,
          updated_by: user._id,
        }], { session })
      })

      const roleDetails = await loadRoleDetails(user)
      return res.json({
        pendingApproval: true,
        message: 'Your details change has been submitted for bank approval.',
        user: {
          id: user.id,
          userID: user.userID,
          name: user.name,
          email: user.email,
          emailVerified: Boolean(user.email_verified),
          emailVerifiedAt: user.email_verified_at ?? null,
          role: user.role,
          ...roleDetails,
        },
      })
    }

    if (emailChanged) {
      user.email_verified = true
      user.email_verified_at = new Date()
    }
    user.name = output.name
    user.email = output.email
    user.set('audit_trail.modified_at', new Date())
    await user.save()

    if (user.role === 'Bank') {
      const bank = await Bank.findOne({ user_id: user._id })
      if (bank) {
        if (cleanBankName) bank.bank_name = cleanBankName
        if (cleanPhone) bank.contact_number = cleanPhone
        if (cleanAddress) bank.address = cleanAddress
        bank.set('audit_trail.modified_at', new Date())
        await bank.save()
      }
    }

    const roleDetails = await loadRoleDetails(user)
    res.json({
      pendingApproval: false,
      message: MESSAGES.AUTH.PROFILE_UPDATED,
      user: {
        id: user.id,
        userID: user.userID,
        name: user.name,
        email: user.email,
        emailVerified: Boolean(user.email_verified),
        emailVerifiedAt: user.email_verified_at ?? null,
        role: user.role,
        ...roleDetails,
      },
    })
  } catch (error) {
    console.error('Update profile error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.GENERAL.SERVER_ERROR })
  }
}

export async function checkUserIdAvailability(req, res) {
  try {
    const rawUserID = req.query.userID ?? req.query.username ?? ''
    const userID = typeof rawUserID === 'string' ? rawUserID.trim() : ''
    if (!userID) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        available: false,
        message: 'User ID is required',
      })
    }
    if (userID.length < 6) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        available: false,
        message: 'User ID must be at least 6 characters',
      })
    }
    if (/\d/.test(userID)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        available: false,
        message: 'User ID cannot contain numbers',
      })
    }
    if (!USER_ID.test(userID)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        available: false,
        message: 'User ID may only contain letters, dot, dash, and underscore',
      })
    }

    const existing = await User.findOne({ userID })
      .collation({ locale: 'en', strength: 2 })
      .select('_id')
      .lean()

    if (existing) {
      return res.json({ available: false, message: 'Username is not available' })
    }

    return res.json({ available: true, message: 'Username is available' })
  } catch (error) {
    console.error('Check user ID availability error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      available: false,
      message: 'Unable to check user ID availability',
    })
  }
}

export async function logout(req, res) {
  const sid = req.auth?.sid || extractSessionIdFromReq(req)
  if (sid) {
    await Session.deleteOne({ session_id: sid })
  }
  res.clearCookie(ACCESS_COOKIE, cookieBaseOpts)
  res.clearCookie(REFRESH_COOKIE, cookieBaseOpts)
  res.status(HTTP_STATUS.NO_CONTENT).end()
}