import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { imageKeyPattern } from '../utils/s3.js'
import {
  fieldFromSchema,
  PHONE,
  userSpec,
  validatePassword,
  validateSection,
} from './validate.js'


const imageOverrides = (label, purpose) => ({
  label, required: false, max: 100, pattern: imageKeyPattern(purpose), message: `${label} must be an uploaded image`,
})

// bank_id and user_id are never accepted from the client; they are set by the server.
const agentSpec = {
  address: fieldFromSchema(Agent, 'address', { label: 'Address', max: 300 }),
  phone_no: fieldFromSchema(Agent, 'phone_no', {
    label: 'Phone', pattern: PHONE, message: 'Phone must be 7–20 digits (may start with +)',
  }),
  agent_id_type: fieldFromSchema(Agent, 'agent_id_type', { label: 'ID type', required: false, max: 60 }),
  agent_id_number: fieldFromSchema(Agent, 'agent_id_number', { label: 'ID number', required: false, max: 60 }),
  agent_photo_url: fieldFromSchema(Agent, 'agent_photo_url', imageOverrides('Photo', 'agent_photo')),
  agent_id_url: fieldFromSchema(Agent, 'agent_id_url', imageOverrides('ID document', 'agent_id')),
  cash_holding_limit: fieldFromSchema(Agent, 'cash_holding_limit', {
    label: 'Cash holding limit', minValue: 0.01, maxValue: 100000000,
  }),
  cash_holding_days: fieldFromSchema(Agent, 'cash_holding_days', {
    label: 'Cash holding days', integer: true, minValue: 1, maxValue: 365,
  }),
}

// Updates send only the fields being changed, so no field is required. Photo fields accept '' or null to clear.
const updateAgentSpec = Object.fromEntries(
  Object.entries(agentSpec).map(([key, field]) => [key, { ...field, required: false }]),
)
const PHOTO_KEYS = ['agent_photo_url', 'agent_id_url']

export function validateUpdateAgent(req, res, next) {
  const body = req.body
  const result = validateSection(body, updateAgentSpec, 'agent')
  for (const key of PHOTO_KEYS) {
    if (body?.[key] === '' || body?.[key] === null) result.output[key] = null
  }

  if (Object.keys(result.errors).length) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.GENERAL.VALIDATION_ERROR, errors: result.errors })
  }

  req.agentUpdate = result.output
  next()
}

// The bank-wide defaults follow the same rules as the values on one agent.
export function validateAgentDefaults(req, res, next) {
  const { cash_holding_limit, cash_holding_days } = agentSpec
  const result = validateSection(req.body, { cash_holding_limit, cash_holding_days }, 'defaults')
  if (Object.keys(result.errors).length) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.GENERAL.VALIDATION_ERROR, errors: result.errors })
  }
  req.agentDefaults = result.output
  next()
}

export function validateAddAgent(req, res, next) {
  const body = req.body ?? {}
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  // The password is validated separately so it is never altered by text sanitizing.
  const { password, ...userRest } = isObject(body.user) ? body.user : { user: body.user }

  const user = validateSection(userRest, userSpec, 'user')
  const agent = validateSection(body.agent, agentSpec, 'agent')
  const errors = { ...user.errors, ...agent.errors }

  for (const key of Object.keys(body)) {
    if (key !== 'user' && key !== 'agent' && key !== 'emailVerificationToken') errors[key] = 'Unexpected field'
  }
  validatePassword(password, errors)

  if (Object.keys(errors).length) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.GENERAL.VALIDATION_ERROR, errors })
  }

  req.newAgent = {
    user: { ...user.output, password },
    agent: agent.output,
    emailVerificationToken: typeof body.emailVerificationToken === 'string' ? body.emailVerificationToken : '',
  }
  next()
}
