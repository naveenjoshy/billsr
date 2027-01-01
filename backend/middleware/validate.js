import { User } from '../models/User.js'
import { passwordStrengthError } from '../utils/passwordPolicy.js'
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g
// Only full tags such as <b> or </script>; a lone < or > in a name is kept (React escapes it on output).
const MARKUP = /<\/?[a-zA-Z][^<>]*>/g
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const OBJECT_KEYS_DENIED = /^\$|\./

export const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function sanitizeText(value) {
  return value.replace(CONTROL_CHARS, '').replace(MARKUP, '').replace(/\s+/g, ' ').trim()
}

// Reads type, required flag, enum and casing rules straight from the Mongoose schema.
function fieldFromSchema(model, path, overrides = {}) {
  const schemaType = model.schema.path(path)
  if (!schemaType) throw new Error(`${model.modelName} has no path "${path}"`)
  return {
    type: schemaType.instance,
    required: Boolean(schemaType.isRequired),
    enum: schemaType.enumValues?.length ? schemaType.enumValues : undefined,
    lowercase: Boolean(schemaType.options?.lowercase),
    ...overrides,
  }
}

function coerce(name, field, raw) {
  switch (field.type) {
    case 'String': {
      if (typeof raw !== 'string') throw new Error(`${name} must be text`)
      const value = sanitizeText(raw)
      const result = field.lowercase ? value.toLowerCase() : value
      if (field.enum && !field.enum.includes(result)) {
        throw new Error(`${name} must be one of: ${field.enum.join(', ')}`)
      }
      if (field.pattern && !field.pattern.test(result)) {
        throw new Error(field.message || `${name} is invalid`)
      }
      if (field.validate && typeof field.validate === 'function') {
        field.validate(result)
      }
      if (field.min && result.length < field.min) {
        throw new Error(field.minMessage || `${name} must be at least ${field.min} characters`)
      }
      if (field.max && result.length > field.max) {
        throw new Error(field.maxMessage || `${name} must be at most ${field.max} characters`)
      }
      return result
    }
    case 'Date': {
      if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
        throw new Error(`${name} must be a date in YYYY-MM-DD format`)
      }
      const date = new Date(`${raw.trim()}T00:00:00.000Z`)
      if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw.trim()) {
        throw new Error(`${name} is not a valid date`)
      }
      return date
    }
    case 'Boolean':
      if (typeof raw !== 'boolean') throw new Error(`${name} must be true or false`)
      return raw
    case 'Number':
    case 'Decimal128': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error(`${name} must be a number`)
      if (field.integer && !Number.isInteger(raw)) throw new Error(`${name} must be a whole number`)
      if (field.type === 'Decimal128' && Math.round(raw * 100) / 100 !== raw) {
        throw new Error(`${name} may have at most 2 decimal places`)
      }
      if (field.minValue !== undefined && raw < field.minValue) {
        throw new Error(`${name} must be at least ${field.minValue}`)
      }
      if (field.maxValue !== undefined && raw > field.maxValue) {
        throw new Error(`${name} must be at most ${field.maxValue}`)
      }
      return raw
    }
    default:
      throw new Error(`Unsupported field type for ${name}`)
  }
}

/**
 * Validates, type-checks and sanitizes one section of the request body.
 * Unknown keys are rejected so only schema fields can ever reach the database.
 */
export function validateSection(input, spec, label) {
  const errors = {}
  const output = {}

  if (!isPlainObject(input)) {
    return { errors: { [label]: `${label} details are required` }, output }
  }

  for (const key of Object.keys(input)) {
    if (OBJECT_KEYS_DENIED.test(key) || !(key in spec)) {
      errors[`${label}.${key}`] = 'Unexpected field'
    }
  }

  for (const [key, field] of Object.entries(spec)) {
    const raw = input[key]
    const empty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
    const required = typeof field.required === 'function' ? field.required(input) : field.required
    if (empty) {
      if (required) errors[`${label}.${key}`] = `${field.label ?? key} is required`
      continue
    }
    try {
      output[key] = coerce(field.label ?? key, field, raw)
    } catch (error) {
      errors[`${label}.${key}`] = error.message
    }
  }

  return { errors, output }
}

export const PHONE = /^\+?[0-9][0-9 ()-]{6,19}$/
export const PHONE_MESSAGE = 'Phone must be 7–20 digits (may start with +)'
// An edit must not empty a detail that signup requires. Records that are already empty can still be edited.
export function blankedCustomerDetail(customer, { shopName, address }) {
  const blanked = (next, current) => next !== undefined && !String(next).trim() && Boolean(current?.trim())
  if (blanked(shopName, customer.shop_name)) return 'Business or trade name cannot be empty.'
  if (blanked(address, customer.address)) return 'Customer address cannot be empty.'
  return null
}
export const USER_ID = /^[A-Za-z._-]+$/
export const NAME = /^[A-Za-z\s.'-]+$/

export function validateEmailFormat(email) {
  // Length first: the pattern backtracks badly on very long input.
  if (email.length > 254 || !EMAIL.test(email)) {
    throw new Error('Email is invalid')
  }
  const atIndex = email.indexOf('@')
  if (atIndex === -1) {
    throw new Error('Email is invalid')
  }
  const localPart = email.slice(0, atIndex)
  if (localPart.length < 3) {
    throw new Error('Email must have at least 3 characters before the @ symbol')
  }
  if (/^\d+$/.test(localPart) || !/[a-zA-Z]/.test(localPart)) {
    throw new Error('Email cannot be all numbers before the @ symbol')
  }
}

function getUserSpec(User) {
  return {
    userID: fieldFromSchema(User, 'userID', {
      label: 'User ID',
      min: 6,
      max: 40,
      minMessage: 'User ID must be at least 6 characters',
      validate: (val) => {
        if (/\d/.test(val)) {
          throw new Error('User ID cannot contain numbers')
        }
        if (!USER_ID.test(val)) {
          throw new Error('User ID may only contain letters, dot, dash, and underscore')
        }
        if (val.length < 6) {
          throw new Error('User ID must be at least 6 characters')
        }
      },
    }),
    name: fieldFromSchema(User, 'name', {
      label: 'Name',
      min: 2,
      max: 120,
      validate: (val) => {
        if (/\d/.test(val)) {
          throw new Error('Name cannot contain numbers')
        }
        if (!NAME.test(val)) {
          throw new Error('Name may only contain letters, spaces, hyphens, and apostrophes')
        }
      },
    }),
    email: fieldFromSchema(User, 'email', {
      label: 'Email',
      max: 254,
      validate: (val) => {
        validateEmailFormat(val)
      },
    }),
  }
}

// Temporary passwords follow the same rule as the ones people choose.
export function validatePassword(password, errors) {
  const weakness = passwordStrengthError(password)
  if (weakness) errors['user.password'] = weakness
}

// The user-field rules, built once from the User schema and shared by the bank and agent validators.
export const userSpec = getUserSpec(User)

export { EMAIL, fieldFromSchema }

