import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import '../models/Agent.js'
import '../models/Bank.js'
import '../models/Scheme.js'
import '../models/User.js'
import { sendEmailOtp } from '../utils/mailer.js'
import {
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  generateOtpCode,
  getOtpTtlSeconds,
  hashOtpCode,
  isValidEmail,
  normalizeEmail,
  verifyOtpHash,
} from '../utils/otp.js'
import { istReportRange } from '../utils/istDay.js'
import { buildCustomerStatement } from '../utils/statement.js'
import { effectiveStatus, num } from './bank.common.js'

const COOKIE = 'customerToken'
const SESSION_MS = 30 * 60 * 1000
const COOKIE_OPTS = { httpOnly: true, sameSite: 'strict', secure: true, path: '/api/customer' }
const PURPOSE = 'customer_login'
const RANGES = ['today', 'week', 'month', 'financialYear', 'custom']
// Own key, so a customer's login can never pass as a staff login.
const secret = () => `${process.env.JWT_SECRET}_customer`

// Customer records this email may see: the address was proven by OTP when saved, and the bank has approved the customer.
// One person can have several records, for example with two banks.
async function accountsFor(email) {
  const rows = await Customer.find({ email, email_verified: true })
    .collation({ locale: 'en', strength: 2 })
    .populate('bank_id', 'bank_name phone')
    .populate({ path: 'agent_id', select: 'phone_no user_id', populate: { path: 'user_id', select: 'name' } })
    .lean()
  return rows.filter((row) => ['A', 'I'].includes(effectiveStatus(row)))
}

const sentReply = (res) => res.json({
  message: 'If this email is registered, a login code has been sent to it.',
  cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
})

export async function sendPortalOtp(req, res) {
  const target = normalizeEmail(req.body.email)
  if (!isValidEmail(target)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
  }
  try {
    // Every path answers the same, so the reply does not show who is a customer.
    if (!(await accountsFor(target)).length) return sentReply(res)
    const last = await OtpChallenge.findOne({ target, purpose: PURPOSE }).sort({ created_at: -1 }).lean()
    if (last && Date.now() - new Date(last.created_at).getTime() < OTP_RESEND_COOLDOWN_SECONDS * 1000) {
      return sentReply(res)
    }

    const code = generateOtpCode()
    const ttlSeconds = getOtpTtlSeconds()
    await OtpChallenge.deleteMany({ target, purpose: PURPOSE })
    const challenge = await OtpChallenge.create({
      target,
      purpose: PURPOSE,
      code_hash: hashOtpCode({ code, target, purpose: PURPOSE }),
      expires_at: new Date(Date.now() + ttlSeconds * 1000),
    })
    // Not awaited, so the reply takes as long whether or not mail is sent.
    sendEmailOtp({ to: target, code, purpose: PURPOSE, ttlSeconds }).catch((error) => {
      console.error('Customer login OTP email error:', error)
      return OtpChallenge.deleteOne({ _id: challenge._id }).catch(() => null)
    })
    return sentReply(res)
  } catch (error) {
    console.error('Customer login OTP send error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to send the login code.' })
  }
}

export async function verifyPortalOtp(req, res) {
  const target = normalizeEmail(req.body.email)
  const code = req.body.code.trim()
  const refuse = () => res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid or expired code.' })
  if (!isValidEmail(target) || !/^\d{6}$/.test(code)) return refuse()
  try {
    // The guess is counted in the database before the code is checked, so parallel guesses cannot all pass.
    const challenge = await OtpChallenge.findOneAndUpdate(
      { target, purpose: PURPOSE, expires_at: { $gt: new Date() }, attempts: { $lt: OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { sort: { created_at: -1 }, returnDocument: 'after' },
    )
    if (!challenge || !verifyOtpHash({ code, target, purpose: PURPOSE, expectedHash: challenge.code_hash })) return refuse()
    // Only the request that removes the code gets a login.
    const { deletedCount } = await OtpChallenge.deleteOne({ _id: challenge._id })
    if (!deletedCount) return refuse()

    const token = jwt.sign({ email: target }, secret(), { expiresIn: SESSION_MS / 1000 })
    res.cookie(COOKIE, token, { ...COOKIE_OPTS, maxAge: SESSION_MS })
    return res.json({ ok: true })
  } catch (error) {
    console.error('Customer login OTP verify error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to verify the code.' })
  }
}

export function requireCustomer(req, res, next) {
  try {
    req.customerEmail = jwt.verify(req.cookies?.[COOKIE], secret()).email
  } catch {
    return res.status(HTTP_STATUS.UNAUTHORIZED).json({ message: 'Please sign in again.' })
  }
  next()
}

export function logoutPortal(_req, res) {
  res.clearCookie(COOKIE, COOKIE_OPTS)
  res.status(HTTP_STATUS.NO_CONTENT).end()
}

export async function getPortalProfile(req, res) {
  try {
    const rows = await accountsFor(req.customerEmail)
    const enrolments = await CustomerScheme.find({ customer_id: { $in: rows.map((r) => r._id) } })
      .populate('scheme_id', 'scheme_name')
      .lean()
    res.json({
      email: req.customerEmail,
      accounts: rows.map((c) => ({
        id: String(c._id),
        name: c.name,
        shopName: c.shop_name || '',
        accountNo: c.account_no ?? '',
        phone: c.phone,
        address: c.address || '',
        category: c.type || '',
        active: effectiveStatus(c) === 'A',
        bankName: c.bank_id?.bank_name || '',
        bankPhone: c.bank_id?.phone || '',
        agentName: c.agent_id?.user_id?.name || '',
        agentPhone: c.agent_id?.phone_no || '',
        schemes: enrolments
          .filter((e) => String(e.customer_id) === String(c._id) && e.scheme_id)
          .map((e) => ({
            id: String(e.scheme_id._id),
            name: e.scheme_id.scheme_name,
            monthlyTarget: e.monthly_target == null ? null : num(e.monthly_target),
          })),
      })),
    })
  } catch (error) {
    console.error('Customer profile error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load your profile.' })
  }
}

export async function getPortalStatement(req, res) {
  try {
    const { id } = req.params
    // Looked up among this email's own records, so another customer's id answers "not found".
    const customer = mongoose.isValidObjectId(id)
      && (await accountsFor(req.customerEmail)).find((row) => String(row._id) === id)
    if (!customer) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Account not found.' })

    const range = RANGES.includes(req.query.range) ? req.query.range : 'month'
    const { startDate, endDate, schemeId } = req.query
    const { start, end, rangeLabel } = istReportRange(range, startDate, endDate)
    const schemeFilter = schemeId && mongoose.isValidObjectId(schemeId) ? { scheme_id: schemeId } : {}
    const statement = await buildCustomerStatement({ customerId: customer._id, schemeFilter, start, end })
    res.json({ period: { range, label: rangeLabel, startDate: start.toISOString(), endDate: end.toISOString() }, ...statement })
  } catch (error) {
    console.error('Customer statement error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load your statement.' })
  }
}
