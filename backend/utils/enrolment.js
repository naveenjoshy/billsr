import mongoose from 'mongoose'
import { Scheme } from '../models/Scheme.js'

export const SCHEME_UNAVAILABLE = 'SCHEME_UNAVAILABLE'

// Every write that changes a scheme document holds this lock, so two of them never conflict in the database.
export const schemeLockKey = (schemeId) => `scheme_${schemeId}`

// Run inside the caller's transaction. Every scheme must be active and belong to this bank. The write to each
// scheme document makes a concurrent scheme delete conflict with this enrolment, so one of them fails.
export async function touchEnrollableSchemes(bankId, schemeIds, session) {
  const ids = [...new Set(schemeIds.map(String))]
  const valid = ids.length > 0 && ids.every((id) => mongoose.isValidObjectId(id))
  const { matchedCount } = valid
    ? await Scheme.updateMany({ _id: { $in: ids }, bank_id: bankId, status: 'A' }, { $set: {} }, { session })
    : { matchedCount: 0 }
  if (matchedCount !== ids.length) {
    throw Object.assign(new Error('One or more selected schemes are not available for this bank.'), { code: SCHEME_UNAVAILABLE })
  }
}

export function sendIfSchemeUnavailable(error, res) {
  if (error?.code !== SCHEME_UNAVAILABLE) return false
  res.status(400).json({ message: error.message })
  return true
}
