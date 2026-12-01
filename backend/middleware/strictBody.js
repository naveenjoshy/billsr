import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'

const OBJECT_KEYS_DENIED = /^\$|\./

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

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

    return next()
  }
}

export const requireEmptyBody = requireStrictBody({}, { allowEmpty: true })
