export const PHONE_PREFIX = '+91'
export const PHONE_DIGITS = 10
const PHONE_COUNTRY_CODE = '91'
export const HTTP_URL = /^https?:\/\/\S+$/i
export const USER_ID = /^[A-Za-z._-]+$/
export const NAME = /^[A-Za-z\s.'-]+$/

export function validateEmail(email) {
  const trimmed = String(email || '').trim()
  if (!trimmed) return 'Email is required'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
    return 'Email is invalid'
  }
  const atIndex = trimmed.indexOf('@')
  const localPart = trimmed.slice(0, atIndex)
  if (localPart.length < 3) {
    return 'Email must have at least 3 characters before the @ symbol'
  }
  if (/^\d+$/.test(localPart) || !/[a-zA-Z]/.test(localPart)) {
    return 'Email cannot be all numbers before the @ symbol'
  }
  return null
}

export function validateUserID(userID) {
  const trimmed = String(userID || '').trim()
  if (!trimmed) return 'User ID is required'
  if (/\d/.test(trimmed)) {
    return 'User ID cannot contain numbers'
  }
  if (trimmed.length < 6) {
    return 'User ID must be at least 6 characters'
  }
  if (trimmed.length > 40) {
    return 'User ID is too long'
  }
  if (!USER_ID.test(trimmed)) {
    return 'User ID may only contain letters, dot, dash, and underscore'
  }
  return null
}

// Keeps only the local 10 digits. A pasted country code is dropped ("+91 98765 43210" -> "9876543210"),
// and the same function parses stored values ("+919876543210") back into the input.
export function normalizePhoneDigits(raw) {
  let digits = String(raw ?? '').replace(/\D/g, '')
  if (digits.length === PHONE_COUNTRY_CODE.length + PHONE_DIGITS && digits.startsWith(PHONE_COUNTRY_CODE)) {
    digits = digits.slice(PHONE_COUNTRY_CODE.length)
  }
  return digits.slice(0, PHONE_DIGITS)
}

// Storage format: "+91" followed by the 10 local digits. Empty stays empty.
export const toStoredPhone = (digits) => (digits ? PHONE_PREFIX + digits : '')

export function validatePhone(digits, label = 'Phone') {
  const trimmed = String(digits || '').trim()
  if (!trimmed) return `${label} is required`
  if (!/^\d{10}$/.test(trimmed)) return `${label} must be exactly 10 digits`
  return null
}

export function validateName(name, label = 'Name') {
  const trimmed = String(name || '').trim()
  if (!trimmed) return `${label} is required`
  if (/\d/.test(trimmed)) {
    return `${label} cannot contain numbers`
  }
  if (trimmed.length < 2) {
    return `${label} must be at least 2 characters`
  }
  if (trimmed.length > 120) {
    return `${label} is too long`
  }
  if (!NAME.test(trimmed)) {
    return `${label} may only contain letters, spaces, hyphens, and apostrophes`
  }
  return null
}
