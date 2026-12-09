import { HTTP_STATUS } from '../constants/httpConstants.js'

const LABELS = { userID: 'User ID', email: 'Email' }

// Answers 409 when a login user ID or email is already taken. Returns true when it answered, so the caller can stop.
export function sendIfDuplicateUser(error, res) {
  if (error?.code !== 11000) return false
  const field = Object.keys(error.keyPattern ?? {})[0]
  res.status(HTTP_STATUS.CONFLICT).json({
    message: `${LABELS[field] ?? 'A value'} is already in use`,
    errors: field in LABELS ? { [`user.${field}`]: `${LABELS[field]} is already in use` } : undefined,
  })
  return true
}
