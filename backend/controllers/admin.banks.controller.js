import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { Bank } from '../models/Bank.js'
import { User } from '../models/User.js'
import { verifyEmailVerificationToken } from '../utils/otp.js'
import { DAY_MS } from './bank.common.js'
import { istDayLabel } from '../utils/istDay.js'
import { blockedSince, isBankBlocked, recordLiftedBlock } from '../utils/bankAccess.js'
import { sendLicenseRenewalReminder, sendOnboardingConfirmationEmail } from '../utils/mailer.js'
import { emitToBank, emitToSuperadmin } from '../realtime/socket.js'
import { sendIfDuplicateUser } from '../utils/duplicateUser.js'

const EXPIRING_WINDOW_DAYS = 15
const MAX_EXTENSION_DAYS = 365
// One renewal reminder per bank per day, so repeated clicks do not fill the bank's inbox.
const REMINDER_GAP_MS = DAY_MS
// Days before expiry at which the automatic reminder goes out.
const REMINDER_DAYS = [1, 7, 15]

// Tells the bank and the superadmins that a bank's status changed.
function emitBankStatus(bank, serialized) {
  emitToBank(bank._id, 'bank:status_updated', { bank: serialized })
  emitToSuperadmin('bank:status_updated', { bank: serialized })
}

function deriveStatus(bank, now = Date.now()) {
  const accountStatus = bank.compliance_status?.account_status
  if (accountStatus === 'Suspended') return 'suspended'
  if (isBankBlocked(bank, now)) return 'expired'
  if (accountStatus === 'Grace') return 'grace'
  const expiry = new Date(bank.license_expiry).getTime()
  return expiry - now <= EXPIRING_WINDOW_DAYS * DAY_MS ? 'expiring' : 'active'
}

function initialsOf(name = '') {
  const words = name.trim().split(/\s+/).filter(Boolean)
  return (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).toUpperCase()
}

function serializeBank(bank, agentCounts) {
  const owner = bank.user_id && typeof bank.user_id === 'object' ? bank.user_id : null
  return {
    _id: String(bank._id),
    code: owner?.userID ?? String(bank._id).slice(-6).toUpperCase(),
    initials: initialsOf(bank.bank_name),
    name: bank.bank_name,
    ceo: bank.name_ceo ?? null,
    address: bank.address,
    licenseExpiry: bank.license_expiry,
    graceEnd: bank.compliance_status?.grace_period_end ?? null,
    status: deriveStatus(bank),
    reminderSentAt: bank.compliance_status?.last_renewal_reminder_sent ?? null,
    canRemind: !(Date.now() - new Date(bank.compliance_status?.last_renewal_reminder_sent ?? 0).getTime() < REMINDER_GAP_MS),
    agentCount: agentCounts.get(String(bank._id)) ?? 0,
  }
}

async function loadAgentCounts() {
  const rows = await Agent.aggregate([{ $group: { _id: '$bank_id', count: { $sum: 1 } } }])
  return new Map(rows.map((row) => [String(row._id), row.count]))
}

function buildSummary(banks) {
  const count = (status) => banks.filter((bank) => bank.status === status).length
  return {
    total: banks.length,
    active: count('active'),
    expiring: count('expiring'),
    grace: count('grace'),
    suspended: count('suspended'),
  }
}

export async function listBanks(req, res) {
  try {
    const [banks, agentCounts] = await Promise.all([
      Bank.find().populate('user_id', 'userID').sort({ bank_name: 1 }).lean(),
      loadAgentCounts(),
    ])
    const items = banks
      .map((bank) => serializeBank(bank, agentCounts))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))
    res.json({ banks: items, summary: buildSummary(items) })
  } catch (error) {
    console.error('List banks error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.LOAD_FAILED })
  }
}

async function loadBankForUpdate(req, res) {
  const { id } = req.params
  if (!mongoose.isValidObjectId(id)) {
    res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    return null
  }
  const justification = typeof req.body?.justification === 'string' ? req.body.justification.trim() : ''
  if (!justification) {
    res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.JUSTIFICATION_REQUIRED })
    return null
  }
  const bank = await Bank.findById(id)
  if (!bank) {
    res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.NOT_FOUND })
    return null
  }
  return { bank, justification }
}

async function saveWithAudit(req, bank, justification, changes) {
  const actor = req.auth.sub
  const logs = Object.entries(changes).map(([field, [previous, next]]) => ({
    collection_name: 'banks',
    document_id: bank._id,
    description: justification,
    changed_field: field,
    previous_value: previous,
    new_value: next,
    updated_by: actor,
  }))
  bank.set('audit_trail.modified_at', new Date())
  bank.set('audit_trail.modified_by', actor)
  await withAuditTransaction(async (session) => {
    await bank.save({ session })
    await AuditLog.insertMany(logs, { session })
  })
}

export async function onboardBank(req, res) {
  const { user: userInput, bank: bankInput, emailVerificationToken } = req.onboarding
  const actor = req.auth.sub
  try {
    if (
      !verifyEmailVerificationToken(emailVerificationToken, {
        email: userInput.email,
        purpose: 'bank_onboard',
        requestedBy: actor,
      })
    ) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Please verify the bank email address with OTP before onboarding.',
        errors: { 'user.email': 'Email verification via OTP is required' },
      })
    }

    // Unique indexes may not be built yet, so enforce uniqueness explicitly.
    const clash = await User.findOne({
      $or: [{ email: userInput.email }, { userID: userInput.userID }],
    })
      .collation({ locale: 'en', strength: 2 })
      .lean()
    if (clash) {
      const field = clash.email?.toLowerCase() === userInput.email ? 'email' : 'userID'
      const label = field === 'email' ? 'Email' : 'User ID'
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: `${label} is already in use`,
        errors: { [`user.${field}`]: `${label} is already in use` },
      })
    }

    const password_hash = await bcrypt.hash(userInput.password, 12)

    // The login, the bank and the audit row save together, or not at all.
    const bank = await withAuditTransaction(async (session) => {
      const [user] = await User.create([{
        userID: userInput.userID,
        name: userInput.name,
        email: userInput.email,
        email_verified: true,
        email_verified_at: new Date(),
        password_hash,
        role: 'Bank',
      }], { session })

      const [bank] = await Bank.create([{
        user_id: user._id,
        bank_name: bankInput.bank_name,
        address: bankInput.address,
        phone: bankInput.phone,
        name_ceo: bankInput.name_ceo,
        designation: bankInput.designation,
        license_expiry: bankInput.license_expiry,
        compliance_status: {
          account_status: bankInput.account_status ?? 'Active',
          grace_period_end: bankInput.grace_period_end,
        },
        audit_trail: { created_by: actor, modified_by: actor },
      }], { session })

      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'banks',
        document_id: bank._id,
        description: 'Bank onboarded',
        changed_field: 'bank',
        new_value: { bank_name: bank.bank_name, userID: user.userID },
        updated_by: actor,
      }], { session })
      return bank
    })

    sendOnboardingConfirmationEmail({
      to: userInput.email,
      recipientName: userInput.name,
      roleLabel: 'Bank',
      organizationName: bank.bank_name,
      userID: userInput.userID,
      temporaryPassword: userInput.password,
    }).catch((mailErr) => {
      console.error('Bank onboarding confirmation email failed:', mailErr)
    })

    const agentCounts = await loadAgentCounts()
    await bank.populate('user_id', 'userID')
    res.status(HTTP_STATUS.CREATED).json({ bank: serializeBank(bank.toObject(), agentCounts) })
  } catch (error) {
    if (sendIfDuplicateUser(error, res)) return
    console.error('Onboard bank error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.ONBOARD_FAILED })
  }
}

export async function extendLicense(req, res) {
  try {
    const loaded = await loadBankForUpdate(req, res)
    if (!loaded) return
    const { bank, justification } = loaded

    if (bank.compliance_status.account_status === 'Suspended') {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: MESSAGES.BANK.SUSPENDED_LICENSE_EXTENSION })
    }

    const { days, expiryDate } = req.body ?? {}
    let newExpiry
    if (expiryDate) {
      newExpiry = new Date(`${expiryDate}T00:00:00.000Z`)
      if (Number.isNaN(newExpiry.getTime()) || newExpiry <= new Date() || newExpiry <= bank.license_expiry) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.FUTURE_EXPIRY_REQUIRED })
      }
    } else if (Number.isInteger(days) && days > 0 && days <= MAX_EXTENSION_DAYS) {
      newExpiry = new Date(Math.max(bank.license_expiry.getTime(), Date.now()) + days * DAY_MS)
    } else {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.EXTENSION_DAYS_OR_DATE_REQUIRED })
    }

    const since = blockedSince(bank)
    const previousExpiry = bank.license_expiry
    const previousStatus = bank.compliance_status.account_status
    bank.license_expiry = newExpiry
    bank.compliance_status.account_status = 'Active'
    bank.compliance_status.grace_period_end = undefined
    // The new term has had no reminder yet.
    bank.compliance_status.last_renewal_reminder_sent = undefined
    recordLiftedBlock(bank, since)

    await saveWithAudit(req, bank, justification, {
      license_expiry: [previousExpiry, newExpiry],
      'compliance_status.account_status': [previousStatus, 'Active'],
    })

    const agentCounts = await loadAgentCounts()
    await bank.populate('user_id', 'userID')
    const serialized = serializeBank(bank.toObject(), agentCounts)
    emitBankStatus(bank, serialized)
    res.json({ bank: serialized })
  } catch (error) {
    console.error('Extend license error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.EXTEND_LICENSE_FAILED })
  }
}

export async function setSuspension(req, res) {
  try {
    const loaded = await loadBankForUpdate(req, res)
    if (!loaded) return
    const { bank, justification } = loaded

    if (typeof req.body?.suspend !== 'boolean') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.SUSPEND_BOOLEAN_REQUIRED })
    }
    const previousStatus = bank.compliance_status.account_status
    const nextStatus = req.body.suspend ? 'Suspended' : 'Active'
    const since = blockedSince(bank)
    bank.compliance_status.account_status = nextStatus
    if (req.body.suspend && previousStatus !== 'Suspended') bank.compliance_status.suspended_at = new Date()
    if (!req.body.suspend) bank.compliance_status.grace_period_end = undefined
    recordLiftedBlock(bank, since)

    await saveWithAudit(req, bank, justification, {
      'compliance_status.account_status': [previousStatus, nextStatus],
    })

    const agentCounts = await loadAgentCounts()
    await bank.populate('user_id', 'userID')
    const serialized = serializeBank(bank.toObject(), agentCounts)
    emitBankStatus(bank, serialized)
    res.json({ bank: serialized })
  } catch (error) {
    console.error('Set suspension error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.BANK.UPDATE_LICENSE_STATUS_FAILED })
  }
}

// Emails one bank and records when. Returns null when one already went in the last 24 hours; throws when the mail fails.
// `actorId` is the person who asked; the hourly job has none, so it writes no audit row.
async function emailReminder(bank, actorId = null, at = Date.now()) {
  // Claim the send first, so two clicks or two runs at once cannot both send.
  const now = new Date(at)
  const field = 'compliance_status.last_renewal_reminder_sent'
  const claim = await Bank.updateOne(
    { _id: bank._id, $or: [{ [field]: null }, { [field]: { $lte: new Date(now - REMINDER_GAP_MS) } }] },
    { $set: { [field]: now } },
  )
  if (!claim.modifiedCount) return null

  const previous = bank.compliance_status.last_renewal_reminder_sent
  try {
    await sendLicenseRenewalReminder({
      to: bank.user_id.email,
      recipientName: bank.user_id.name,
      bankName: bank.bank_name,
      expiryLabel: istDayLabel(bank.license_expiry),
    })
  } catch (mailError) {
    await Bank.updateOne({ _id: bank._id }, previous ? { $set: { [field]: previous } } : { $unset: { [field]: 1 } })
    throw mailError
  }

  if (actorId) {
    // The mail has gone, so a failed log entry must not report a failed send.
    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'banks',
      document_id: bank._id,
      description: 'License renewal reminder emailed',
      changed_field: field,
      previous_value: previous ?? null,
      new_value: now,
      updated_by: actorId,
    }).catch((error) => console.error('Renewal reminder audit log failed:', error))
  }
  return now
}

// Sends each expiring bank one reminder per milestone. Safe to run as often as wanted.
export async function sendDueReminders(now = Date.now()) {
  const banks = await Bank.find({
    license_expiry: { $lte: new Date(now + REMINDER_DAYS.at(-1) * DAY_MS), $gte: new Date(now - DAY_MS) },
  }).populate('user_id', 'name email').lean()
  let sent = 0
  for (const bank of banks) {
    if (deriveStatus(bank, now) !== 'expiring' || !bank.user_id?.email) continue
    const expiry = new Date(bank.license_expiry).getTime()
    const daysBefore = REMINDER_DAYS.find((days) => expiry - now <= days * DAY_MS)
    const last = bank.compliance_status.last_renewal_reminder_sent
    // Any reminder since this milestone began counts, including one sent with the button.
    if (last && new Date(last).getTime() >= expiry - daysBefore * DAY_MS) continue
    try {
      if (await emailReminder(bank, null, now)) sent += 1
    } catch (error) {
      console.error(`Renewal reminder email failed for bank ${bank._id}:`, error)
    }
  }
  return sent
}

export async function sendRenewalReminder(req, res) {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }
    const bank = await Bank.findById(id).populate('user_id', 'userID name email').lean()
    if (!bank) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.BANK.NOT_FOUND })
    if (deriveStatus(bank) !== 'expiring') {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: 'Reminders are only sent for licenses that expire soon.' })
    }
    const to = bank.user_id?.email
    if (!to) return res.status(HTTP_STATUS.CONFLICT).json({ message: 'This bank has no email address.' })

    let sentAt
    try {
      sentAt = await emailReminder(bank, req.auth.sub)
    } catch (mailError) {
      console.error('Renewal reminder email failed:', mailError)
      return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to email the reminder. Please try again.' })
    }
    if (!sentAt) return res.status(HTTP_STATUS.CONFLICT).json({ message: 'A reminder was already sent in the last 24 hours.' })

    bank.compliance_status.last_renewal_reminder_sent = sentAt
    res.json({ bank: serializeBank(bank, await loadAgentCounts()) })
  } catch (error) {
    console.error('Renewal reminder error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to send the reminder.' })
  }
}
