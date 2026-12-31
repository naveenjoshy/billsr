import crypto from 'crypto'
import { ipKeyGenerator } from 'express-rate-limit'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { Customer } from '../models/Customer.js'
import { CustomerLoginLimit } from '../models/CustomerLoginLimit.js'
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
import { istDayEnd, istDayKey, istReportRange } from '../utils/istDay.js'
import { buildCustomerStatement } from '../utils/statement.js'
import { canUsePortal, effectiveStatus, num } from './bank.common.js'

const COOKIE = 'customerToken'
const SESSION_MS = 30 * 60 * 1000
const COOKIE_OPTS = { httpOnly: true, sameSite: 'strict', secure: true, path: '/api/customer' }
const PURPOSE = 'customer_login'
const RANGES = ['today', 'week', 'month', 'financialYear', 'custom']
// The first code and three new ones per address; a sign-in, or an hour without a new code, starts the count again.
// The higher total for one email keeps a stranger at one address from using up the owner's codes.
const MAX_CODES = 4
const MAX_CODES_PER_EMAIL = 12
// Names the browser that asked, so wrong guesses elsewhere never touch its code.
const REQUEST_COOKIE = 'customerCode'
// The first code an address asks for may pass the email's total, so a few busy addresses cannot shut the owner out.
const MAX_FIRST_CODES_PER_EMAIL = 24
// Only our own value: cookie-parser turns "j:{...}" into an object, which would act as a database operator.
const requesterOf = (req) => (/^[0-9a-f]{32}$/.test(req.cookies?.[REQUEST_COOKIE]) ? req.cookies[REQUEST_COOKIE] : '')
// Limit ids are joined with a space, which a valid email cannot contain.
const CODE_RESET_MS = 60 * 60 * 1000
const MAX_DAILY_LOGINS = 5
const DAY_LIMIT_MESSAGE = 'You have reached today\'s limit for this email. Please try again tomorrow.'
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
  return rows.filter(canUsePortal)
}

// Counts one use against today's limits in a single write, so parallel requests cannot pass them.
// False when the filter no longer matches: the row exists, so the insert hits its own id.
async function countToday(target, filter, update) {
  const day = istDayKey(new Date())
  try {
    await CustomerLoginLimit.updateOne(
      { _id: `${target} ${day}`, ...filter },
      { ...update, $setOnInsert: { expires_at: istDayEnd(day) } },
      { upsert: true },
    )
    return true
  } catch (error) {
    if (error?.code === 11000) return false
    throw error
  }
}

// Null when another code may be emailed, otherwise why not. Every email is counted, customer or not.
async function takeCode(target, address) {
  const now = Date.now()
  const cooledBefore = new Date(now - OTP_RESEND_COOLDOWN_SECONDS * 1000)
  const own = `${target} ${address}`
  const day = istDayKey(new Date())
  await CustomerLoginLimit.updateMany(
    { _id: { $in: [`${own} ${day}`, `${target} ${day}`] }, sent_at: { $lte: new Date(now - CODE_RESET_MS) } },
    { $set: { codes: 0 } },
  )
  const signIns = { logins: { $not: { $gte: MAX_DAILY_LOGINS } } }
  const update = { $inc: { codes: 1 }, $set: { sent_at: new Date(now) } }
  const counted = await countToday(own, { codes: { $not: { $gte: MAX_CODES } }, sent_at: { $not: { $gt: cooledBefore } } }, update)
  if (counted) {
    const first = (await CustomerLoginLimit.findById(`${own} ${day}`).lean())?.codes === 1
    const emailCap = first ? MAX_FIRST_CODES_PER_EMAIL : MAX_CODES_PER_EMAIL
    if (await countToday(target, { ...signIns, codes: { $not: { $gte: emailCap } } }, update)) return null
    await CustomerLoginLimit.updateOne({ _id: `${own} ${day}` }, { $inc: { codes: -1 } })
  }

  const [mine, all] = await Promise.all([own, target].map((key) => CustomerLoginLimit.findById(`${key} ${day}`).lean()))
  if (all?.logins >= MAX_DAILY_LOGINS) return DAY_LIMIT_MESSAGE
  const full = mine?.codes >= MAX_CODES ? mine : all?.codes >= MAX_CODES_PER_EMAIL ? all : null
  if (full) {
    const minutes = Math.max(1, Math.ceil((full.sent_at.getTime() + CODE_RESET_MS - now) / 60000))
    return `You have asked for too many codes. Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`
  }
  const wait = Math.max(1, Math.ceil(((mine?.sent_at?.getTime() ?? now) + OTP_RESEND_COOLDOWN_SECONDS * 1000 - now) / 1000))
  return `Please wait ${wait}s before requesting another code.`
}

// A code that never went out does not count, and may be asked for again at once. The time is set back rather than
// erased, because the hourly reset is measured from it.
const returnCode = (target, address) => {
  const day = istDayKey(new Date())
  return CustomerLoginLimit.updateMany(
    { _id: { $in: [`${target} ${address} ${day}`, `${target} ${day}`] }, codes: { $gt: 0 } },
    { $inc: { codes: -1 }, $set: { sent_at: new Date(Date.now() - OTP_RESEND_COOLDOWN_SECONDS * 1000) } },
  )
}

export async function sendPortalOtp(req, res) {
  const target = normalizeEmail(req.body.email)
  if (!isValidEmail(target)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
  }
  // One IPv6 subscriber holds a whole block of addresses, so the block counts as one.
  const address = ipKeyGenerator(req.ip ?? '')
  try {
    const refusal = await takeCode(target, address)
    if (refusal) return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({ message: refusal })
  } catch (error) {
    console.error('Customer login limit error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to send a code.' })
  }
  const requester = requesterOf(req) || crypto.randomBytes(16).toString('hex')
  res.cookie(REQUEST_COOKIE, requester, { ...COOKIE_OPTS, maxAge: CODE_RESET_MS })
  // Answered before any customer lookup, so neither the reply nor its timing shows who is a customer.
  res.json({ message: 'If this email is registered, a login code has been sent to it.' })
  await issueLoginCode(target, requester).catch(async (error) => {
    console.error('Customer login OTP error:', error)
    await returnCode(target, address).catch((refundError) => console.error('Customer login limit error:', refundError))
  })
}

async function issueLoginCode(target, requester) {
  if (!(await accountsFor(target)).length) return

  const code = generateOtpCode()
  const ttlSeconds = getOtpTtlSeconds()
  await OtpChallenge.deleteMany({ target, purpose: PURPOSE, requester })
  const challenge = await OtpChallenge.create({
    target,
    requester,
    purpose: PURPOSE,
    code_hash: hashOtpCode({ code, target, purpose: PURPOSE }),
    expires_at: new Date(Date.now() + ttlSeconds * 1000),
  })
  try {
    await sendEmailOtp({ to: target, code, purpose: PURPOSE, ttlSeconds })
  } catch (error) {
    await OtpChallenge.deleteOne({ _id: challenge._id }).catch(() => null)
    throw error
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
      { target, requester: requesterOf(req), purpose: PURPOSE, expires_at: { $gt: new Date() }, attempts: { $lt: OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { sort: { created_at: -1 }, returnDocument: 'after' },
    )
    if (!challenge || !verifyOtpHash({ code, target, purpose: PURPOSE, expectedHash: challenge.code_hash })) return refuse()
    // Only the request that removes the code gets a login.
    const { deletedCount } = await OtpChallenge.deleteOne({ _id: challenge._id })
    if (!deletedCount) return refuse()
    const allowed = await countToday(
      target,
      { logins: { $not: { $gte: MAX_DAILY_LOGINS } } },
      { $inc: { logins: 1 }, $set: { codes: 0 }, $unset: { sent_at: '' } },
    )
    if (!allowed) return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({ message: DAY_LIMIT_MESSAGE })
    await CustomerLoginLimit.deleteOne({ _id: `${target} ${ipKeyGenerator(req.ip ?? '')} ${istDayKey(new Date())}` })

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
    const { startDate, endDate } = req.query
    const { start, end, rangeLabel } = istReportRange(range, startDate, endDate)
    const statement = await buildCustomerStatement({ customerId: customer._id, start, end })
    res.json({ period: { range, label: rangeLabel, startDate: start.toISOString(), endDate: end.toISOString() }, ...statement })
  } catch (error) {
    console.error('Customer statement error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load your statement.' })
  }
}
