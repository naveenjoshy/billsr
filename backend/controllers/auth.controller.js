import bcrypt from 'bcryptjs'
import crypto from 'node:crypto'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { deviceRefusal, phoneHash } from '../utils/deviceApproval.js'
import { Bank } from '../models/Bank.js'
import { DeviceCredential, DEVICE_CREDENTIAL_MS } from '../models/DeviceCredential.js'
import { Session, SESSION_COOKIE_OPTS, SESSION_INACTIVITY_MS } from '../models/Session.js'
import { User } from '../models/User.js'
import { fieldFromSchema, NAME, USER_ID, validateEmailFormat, validateSection } from '../middleware/validate.js'
import { escapeRegex } from '../utils/regex.js'
import { verifyEmailVerificationToken } from '../utils/otp.js'
import { MAX_FAILED_LOGINS, MAX_FAILED_LOGINS_PER_ACCOUNT, clearFailures, isKnownLogin, isLocked, recordFailure, rememberLogin } from '../utils/loginLockout.js'
import { passwordStrengthError } from '../utils/passwordPolicy.js'
import { bankAccessError, licenseNotice } from '../utils/bankAccess.js'

const ACCESS_COOKIE = 'accessToken'
const REFRESH_COOKIE = 'refreshToken'
const REFRESH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
// Valid 60-char bcrypt hash used when no user matches so login timing stays uniform.
const DUMMY_PASSWORD_HASH = '$2b$12$m5UvCEzFqy/AeuF7ZfajHeEqV7Q1PtLlICk4MWadNDIFIIPhM9RNa'
const cookieBaseOpts = SESSION_COOKIE_OPTS

const getRefreshSecret = () =>
  process.env.JWT_REFRESH_SECRET || `${process.env.JWT_SECRET}_refresh`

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
  const sid = crypto.randomBytes(32).toString('hex')
  const now = new Date()
  const fresh = {
    session_id: sid,
    user_id: userId,
    last_activity_at: now,
    expires_at: new Date(now.getTime() + SESSION_INACTIVITY_MS),
  }
  if (oldSid && graceMs) {
    // One transaction, so a renewal cannot outlive a password reset or phone removal that runs at the same time.
    const session = await mongoose.startSession()
    try {
      // withTransaction retries for as long as parallel renewals clash on the old session.
      return await session.withTransaction(async () => {
        // Only the first renewal starts the window; repeats must not extend it.
        await Session.updateOne(
          { session_id: oldSid, superseded: { $ne: true } },
          { $set: { expires_at: new Date(Date.now() + graceMs), superseded: true } },
          { session },
        )
        // A real write, so a delete running now conflicts; it matches nothing once the old session is revoked.
        const held = await Session.updateOne({ session_id: oldSid }, { $set: { last_activity_at: now } }, { session })
        if (!held.matchedCount) return null
        await Session.create([fresh], { session })
        return sid
      })
    } finally {
      await session.endSession()
    }
  }
  if (oldSid) await Session.deleteOne({ session_id: oldSid })
  await Session.create(fresh)
  return sid
}

// Signs in only if what was just checked still holds: a password reset or phone removal that ran meanwhile wins.
// Null when it no longer does.
async function createLoginSession(req, user, oldSid) {
  const sid = crypto.randomBytes(32).toString('hex')
  const now = new Date()
  const session = await mongoose.startSession()
  try {
    return await session.withTransaction(async () => {
      // Real writes, so a reset or removal in progress conflicts with this one.
      const unchanged = await User.updateOne({ _id: user._id, password_hash: user.password_hash }, { $set: { last_login_at: now } }, { session })
      if (!unchanged.matchedCount) return null
      if (user.role === 'Agent' && req.headers?.['x-device-id']) {
        const phone = await Agent.updateOne({ user_id: user._id, 'device.hash': phoneHash(req) }, { $set: { 'device.used_at': now } }, { session })
        if (!phone.matchedCount) return null
      }
      if (oldSid) await Session.deleteOne({ session_id: oldSid }, { session })
      await Session.create([{
        session_id: sid,
        user_id: user._id,
        last_activity_at: now,
        expires_at: new Date(now.getTime() + SESSION_INACTIVITY_MS),
      }], { session })
      return sid
    })
  } finally {
    await session.endSession()
  }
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
      .select('bank_name phone address')
      .lean()
    if (!bank) return {}
    return {
      bankName: bank.bank_name ?? '',
      phone: bank.phone ?? '',
      address: bank.address ?? '',
    }
  }
  return {}
}

export async function login(req, res) {
  const { email, username, password } = req.body ?? {}
  const identifier = (typeof email === 'string' ? email : typeof username === 'string' ? username : '').trim()
  if (!identifier || typeof password !== 'string') {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.REQUIRED_CREDENTIALS })
  }

  const failureKey = `login|${req.ip}|${identifier.toLowerCase()}`
  const accountKey = `login|account|${identifier.toLowerCase()}`
  if (isLocked(failureKey) || (!isKnownLogin(failureKey) && isLocked(accountKey, MAX_FAILED_LOGINS_PER_ACCOUNT))) {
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

  clearFailures(failureKey)
  clearFailures(accountKey)
  rememberLogin(failureKey)
  // Checked only after the password, so it tells a stranger nothing about the account.
  const blocked = await bankAccessError(user._id, user.role)
  if (blocked) {
    return res.status(blocked.errorStatus).json({ message: blocked.errorMessage, code: blocked.errorCode })
  }
  // shortcut: a browser sends no phone id and is let in with the password alone, so phone approval binds only the app.
  // Drop the header test here and in createLoginSession once every agent uses the app.
  const refused = user.role === 'Agent' && req.headers?.['x-device-id'] && await deviceRefusal(req, user._id)
  if (refused) return res.status(refused.status).json(refused.body)
  const oldSid = extractSessionIdFromReq(req)

  const sid = await createLoginSession(req, user, oldSid)
  if (!sid) return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.INVALID_CREDENTIALS })
  if (!user.first_login_at) {
    issueTokens(res, user, { sid, pending: true })
    return res.json({ user: publicUser(user, { mustChangePassword: true }) })
  }
  issueTokens(res, user, { sid })
  // A failed lookup must not block the sign-in it only decorates.
  const notice = user.role === 'Agent' ? await licenseNotice(user._id).catch(() => null) : null
  res.json({ user: publicUser(user), ...(notice && { notice }) })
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

    const blocked = await bankAccessError(user._id, user.role)
    if (blocked) {
      return res.status(blocked.errorStatus).json({ message: blocked.errorMessage, code: blocked.errorCode })
    }

    const sid = await createFreshSession(user._id, payload.sid, RENEWAL_GRACE_MS)
    if (!sid) {
      res.clearCookie(ACCESS_COOKIE, cookieBaseOpts)
      res.clearCookie(REFRESH_COOKIE, cookieBaseOpts)
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.REFRESH_TOKEN_INVALID })
    }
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
    const oldHash = user.password_hash
    const password_hash = await bcrypt.hash(newPassword, 12)
    const sid = crypto.randomBytes(32).toString('hex')
    // Only the event is logged: never the password or its hash.
    const bankId = (await Agent.findOne({ user_id: user._id }).select('bank_id').lean())?.bank_id ?? null
    // A password reset or phone removal deletes this session, so writing to it first makes either one win.
    const changed = await withAuditTransaction(async (session) => {
      const own = await Session.updateOne({ session_id: req.auth.sid, user_id: user._id }, { $set: { last_activity_at: now } }, { session })
      if (!own.matchedCount) return false
      const saved = await User.updateOne(
        { _id: user._id, password_hash: oldHash },
        { $set: { password_hash, first_login_at: now, last_login_at: now, 'audit_trail.modified_at': now } },
        { session },
      )
      if (!saved.matchedCount) return false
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
      await Session.deleteOne({ session_id: req.auth.sid }, { session })
      await Session.create([{
        session_id: sid,
        user_id: user._id,
        last_activity_at: now,
        expires_at: new Date(now.getTime() + SESSION_INACTIVITY_MS),
      }], { session })
      return true
    }, { retryTransient: true })
    if (!changed) return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })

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

    const bank = user.role === 'Bank' ? await Bank.findOne({ user_id: user._id }) : null
    const snapshot = () => ({
      name: user.name,
      email: user.email,
      ...(bank && { bank_name: bank.bank_name, phone: bank.phone, address: bank.address }),
    })
    const previous = snapshot()

    if (emailChanged) {
      user.email_verified = true
      user.email_verified_at = new Date()
    }
    user.name = output.name
    user.email = output.email
    user.set('audit_trail.modified_at', new Date())
    if (bank) {
      if (cleanBankName) bank.bank_name = cleanBankName
      if (cleanPhone) bank.phone = cleanPhone
      if (cleanAddress) bank.address = cleanAddress
      bank.set('audit_trail.modified_at', new Date())
    }

    // The login, the bank details and the audit row save together, or not at all.
    await withAuditTransaction(async (session) => {
      await user.save({ session })
      if (bank) await bank.save({ session })
      await AuditLog.create([{
        bank_id: bank?._id ?? null,
        collection_name: bank ? 'banks' : 'users',
        document_id: bank?._id ?? user._id,
        description: `${user.role} ${user.name} (${user.userID}) updated their profile`,
        changed_field: 'profile',
        previous_value: previous,
        new_value: snapshot(),
        updated_by: user._id,
      }], { session })
    })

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

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')

// One phone per agent: enrolling again replaces the earlier phone.
export async function enrolDevice(req, res) {
  const user = await User.findById(req.auth.sub)
  if (!user || !user.is_active) {
    return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
  }
  const deviceToken = crypto.randomBytes(32).toString('hex')
  const bankId = (await Agent.findOne({ user_id: user._id }).select('bank_id').lean())?.bank_id ?? null
  await withAuditTransaction(async (session) => {
    await DeviceCredential.deleteMany({ user_id: user._id }).session(session)
    await DeviceCredential.create([{
      user_id: user._id,
      token_hash: sha256(deviceToken),
      password_stamp: sha256(user.password_hash),
      expires_at: new Date(Date.now() + DEVICE_CREDENTIAL_MS),
    }], { session })
    await AuditLog.create([{
      bank_id: bankId,
      collection_name: 'users',
      document_id: user._id,
      description: `Biometric sign-in turned on for ${user.userID}`,
      changed_field: 'device_credential',
      updated_by: user._id,
    }], { session })
  })
  res.status(HTTP_STATUS.CREATED).json({ deviceToken })
}

export async function removeDevice(req, res) {
  await DeviceCredential.deleteMany({ user_id: req.auth.sub })
  res.status(HTTP_STATUS.NO_CONTENT).end()
}

export async function deviceLogin(req, res) {
  const credential = await DeviceCredential.findOne({
    token_hash: sha256(req.body.deviceToken),
    expires_at: { $gt: new Date() },
  })
  const user = credential && await User.findById(credential.user_id)
  if (!user || !user.is_active || user.role !== 'Agent' || !user.first_login_at || sha256(user.password_hash) !== credential.password_stamp) {
    if (credential) await credential.deleteOne()
    return res.status(HTTP_STATUS.UNAUTHORIZED).json({
      message: 'Biometric sign-in is no longer valid. Please sign in with your password.',
      code: 'DEVICE_CREDENTIAL_INVALID',
    })
  }
  const blocked = await bankAccessError(user._id, user.role)
  if (blocked) {
    return res.status(blocked.errorStatus).json({ message: blocked.errorMessage, code: blocked.errorCode })
  }
  const refused = await deviceRefusal(req, user._id)
  if (refused) return res.status(refused.status).json(refused.body)
  credential.expires_at = new Date(Date.now() + DEVICE_CREDENTIAL_MS)
  await credential.save()
  const sid = await createLoginSession(req, user, extractSessionIdFromReq(req))
  if (!sid) return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: MESSAGES.AUTH.INVALID_CREDENTIALS })
  issueTokens(res, user, { sid })
  const notice = await licenseNotice(user._id).catch(() => null)
  res.json({ user: publicUser(user), ...(notice && { notice }) })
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