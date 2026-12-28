import { Buffer } from 'node:buffer'

export function passwordStrengthError(password) {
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
