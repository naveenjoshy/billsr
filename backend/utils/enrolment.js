import mongoose from 'mongoose'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { DEFAULT_MONTHLY_TARGET, num } from '../controllers/bank.common.js'

export const SCHEME_UNAVAILABLE = 'SCHEME_UNAVAILABLE'

// Every write that changes a scheme document holds this lock, so two of them never conflict in the database.
export const schemeLockKey = (schemeId) => `scheme_${schemeId}`

const unavailable = () => Object.assign(new Error('One or more selected schemes are not available for this bank.'), { code: SCHEME_UNAVAILABLE })

// Call before locking schemes named by a client, so made-up ids never make a lock or lengthen the time one is held.
export async function assertBankSchemes(bankId, schemeIds) {
  const ids = [...new Set(schemeIds.map(String))]
  if (!ids.every((id) => mongoose.isValidObjectId(id)) || (await Scheme.countDocuments({ _id: { $in: ids }, bank_id: bankId, status: 'A' })) !== ids.length) {
    throw unavailable()
  }
}

// Run inside the caller's transaction. Every scheme must be active and belong to this bank. The write to each
// scheme document makes a concurrent scheme delete conflict with this enrolment, so one of them fails.
export async function touchEnrollableSchemes(bankId, schemeIds, session) {
  const ids = [...new Set(schemeIds.map(String))]
  const valid = ids.length > 0 && ids.every((id) => mongoose.isValidObjectId(id))
  const { matchedCount } = valid
    ? await Scheme.updateMany({ _id: { $in: ids }, bank_id: bankId, status: 'A' }, { $set: {} }, { session })
    : { matchedCount: 0 }
  if (matchedCount !== ids.length) {
    throw unavailable()
  }
}

export function sendIfSchemeUnavailable(error, res) {
  if (error?.code !== SCHEME_UNAVAILABLE) return false
  res.status(400).json({ message: error.message })
  return true
}

export const TARGET_MESSAGE = 'Monthly target must be above 0 for every selected scheme.'

const isTarget = (value) => Number(value) > 0 && Number.isFinite(Number(value))

// True when an edit sends a target that is blank, zero, negative or not a number. A target left out is fine.
export const hasBadTarget = (schemeIds, targets) =>
  Array.isArray(schemeIds) && schemeIds.some((id) => targets?.[id] != null && !isTarget(targets[id]))

// Makes a customer's enrolments match the chosen schemes, inside the caller's transaction. A scheme that already
// has entries is never removed; reading them in the same transaction keeps a collection from slipping past.
// Returns the enrolments the customer really has afterwards, and a notice when a scheme had to be kept.
export async function syncCustomerSchemes({ customer, schemeIds, targets = {}, userId, session }) {
  const current = await CustomerScheme.find({ customer_id: customer._id }).session(session)
  const byScheme = new Map(current.map((cs) => [String(cs.scheme_id), cs]))
  const chosen = new Set(schemeIds.map(String))
  const added = [...chosen].filter((id) => !byScheme.has(id))
  if (added.length) await touchEnrollableSchemes(customer.bank_id, added, session)

  for (const schemeId of chosen) {
    // A change queued before targets were checked may hold a blank one: it keeps the old value.
    const target = isTarget(targets?.[schemeId]) ? Number(targets[schemeId]) : null
    const existing = byScheme.get(schemeId)
    if (!existing && mongoose.isValidObjectId(schemeId)) {
      await CustomerScheme.create([{
        customer_id: customer._id,
        scheme_id: schemeId,
        scheme_opening_amount: 0,
        monthly_target: target ?? DEFAULT_MONTHLY_TARGET,
        remittance_periodicity: 'D',
        audit_trail: { created_by: userId, modified_by: userId },
      }], { session })
    } else if (existing && target != null) {
      existing.monthly_target = target
      if (!existing.audit_trail) existing.audit_trail = {}
      existing.audit_trail.modified_at = new Date()
      existing.audit_trail.modified_by = userId
      await existing.save({ session })
    }
  }

  // One query for all dropped schemes, instead of one per scheme.
  const dropped = current.filter((cs) => !chosen.has(String(cs.scheme_id)))
  const used = new Set(
    (await Transaction.distinct('scheme_id', { customer_id: customer._id, scheme_id: { $in: dropped.map((cs) => String(cs.scheme_id)) } }).session(session)).map(String),
  )
  for (const cs of dropped) {
    if (!used.has(String(cs.scheme_id))) await CustomerScheme.deleteOne({ _id: cs._id }, { session })
  }

  const keptIds = dropped.map((cs) => String(cs.scheme_id)).filter((id) => used.has(id))
  const kept = keptIds.length ? await Scheme.find({ _id: { $in: keptIds } }).select('scheme_name').session(session).lean() : []
  return {
    schemeIds: [...new Set([...chosen, ...keptIds])].sort(),
    notice: keptIds.length
      ? `Still enrolled, because receipts exist: ${kept.map((s) => s.scheme_name).join(', ') || `${keptIds.length} scheme(s)`}.`
      : null,
  }
}

// One enrolled scheme as every screen shows it. `cs` has scheme_id populated; `balance` is from the newest entry, if any.
export function enrolledSchemeView(cs, balance) {
  const scheme = cs.scheme_id
  const id = String(scheme._id)
  const target = cs.monthly_target ?? scheme.default_monthly_target
  return {
    _id: id,
    schemeId: id,
    name: scheme.scheme_name,
    schemeName: scheme.scheme_name,
    description: scheme.scheme_description,
    permittedOperation: scheme.permitted_operation || 'A',
    balance: balance ?? num(cs.scheme_opening_amount),
    monthlyTarget: target != null ? num(target) : DEFAULT_MONTHLY_TARGET,
  }
}
