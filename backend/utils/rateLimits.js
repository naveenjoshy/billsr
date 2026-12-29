import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import { normalizeEmail } from './otp.js'

const dailyLimiter = (limit, keyGenerator) => rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  limit,
  keyGenerator,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many code requests for this email. Please try again tomorrow.' },
})

// Daily caps on emailed codes. One address may ask 10 times for an email; all addresses together 50 times, which
// bounds code guessing while one stranger cannot use up the owner's allowance.
// Unknown emails are counted too, so the limit does not show which accounts exist.
export const emailCodeLimiters = () => [
  dailyLimiter(10, (req) => `${ipKeyGenerator(req.ip)}|${normalizeEmail(req.body?.email)}`),
  dailyLimiter(50, (req) => normalizeEmail(req.body?.email)),
]
