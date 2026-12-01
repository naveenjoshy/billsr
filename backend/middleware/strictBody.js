import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { sanitizeText } from './validate.js'

const OBJECT_KEYS_DENIED = /^\$|\./
const PASSWORD_KEYS = new Set(['password', 'newPassword', 'confirmPassword', 'currentPassword'])

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function sanitizeDeep(value, keyName = '') {
  if (typeof value === 'string') {
    return PASSWORD_KEYS.has(keyName) ? value : sanitizeText(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeep(item))
  }
  if (isPlainObject(value)) {
    const clean = {}
    for (const [k, v] of Object.entries(value)) {
      if (OBJECT_KEYS_DENIED.test(k)) continue
      clean[k] = sanitizeDeep(v, k)
    }
    return clean
  }
  return value
}

export function sanitizeQueryMiddleware(req, _res, next) {
  if (req.query && typeof req.query === 'object') {
    for (const key of Object.keys(req.query)) {
      if (OBJECT_KEYS_DENIED.test(key)) {
        delete req.query[key]
      } else {
        req.query[key] = sanitizeDeep(req.query[key], key)
      }
    }
  }
  return next()
}

function matchesType(value, type) {
  switch (type) {
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'finiteNumber':
      return (
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
      )
    case 'boolean':
      return typeof value === 'boolean'
    case 'array':
      return Array.isArray(value)
    case 'object':
      return isPlainObject(value)
    case 'any':
    default:
      return true
  }
}

/**
 * Middleware factory that enforces a strict allowlist schema on req.body
 * and rejects any unknown keys, Mongo operator keys ($ / .), or wrong types.
 */
export function requireStrictBody(schema = {}, { allowEmpty = false } = {}) {
  const allowedKeys = new Set(Object.keys(schema))

  return function strictBodyMiddleware(req, res, next) {
    const body = req.body
    if (body === undefined) {
      if (allowEmpty && Object.values(schema).every((rule) => !rule.required)) {
        req.body = {}
        return next()
      }
      if (!isPlainObject(body)) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          message: MESSAGES.GENERAL.VALIDATION_ERROR,
          errors: { body: 'Request body must be a JSON object' },
        })
      }
    }

    if (!isPlainObject(body)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: MESSAGES.GENERAL.VALIDATION_ERROR,
        errors: { body: 'Request body must be a JSON object' },
      })
    }

    const errors = {}

    for (const key of Object.keys(body)) {
      if (OBJECT_KEYS_DENIED.test(key) || !allowedKeys.has(key)) {
        errors[key] = 'Unexpected field'
      }
    }

    for (const [key, rule] of Object.entries(schema)) {
      const value = body[key]
      if (value === undefined) {
        if (rule.required) {
          errors[key] = `${key} is required`
        }
        continue
      }
      if (value === null) {
        if (rule.nullable) continue
        if (rule.required) {
          errors[key] = `${key} is required`
          continue
        }
      }
      if (rule.type && value !== null && !matchesType(value, rule.type)) {
        errors[key] = `${key} must be of type ${rule.type}`
      }
    }

    if (Object.keys(errors).length > 0) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: MESSAGES.GENERAL.VALIDATION_ERROR,
        errors,
      })
    }

    for (const [key, rule] of Object.entries(schema)) {
      if (body[key] === undefined) continue
      body[key] = sanitizeDeep(body[key], key)
      if (rule.required && rule.type === 'string' && body[key] === '') {
        errors[key] = `${key} is required`
      }
    }

    if (Object.keys(errors).length > 0) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: MESSAGES.GENERAL.VALIDATION_ERROR,
        errors,
      })
    }

    return next()
  }
}

export const requireEmptyBody = requireStrictBody({}, { allowEmpty: true })
