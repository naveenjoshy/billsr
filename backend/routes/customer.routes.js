import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import {
  getPortalProfile,
  getPortalStatement,
  logoutPortal,
  requireCustomer,
  sendPortalOtp,
  verifyPortalOtp,
} from '../controllers/customer.portal.controller.js'
import { portalSchemas } from '../middleware/requestSchemas.js'
import { emailCodeLimiters } from '../utils/rateLimits.js'

const router = Router()
// Per address, for sending and checking codes together.
const codeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many attempts. Please try again later.' },
})

router.post('/otp/send', codeLimiter, portalSchemas.sendOtp, ...emailCodeLimiters(), sendPortalOtp)
router.post('/otp/verify', codeLimiter, portalSchemas.verifyOtp, verifyPortalOtp)
router.post('/logout', portalSchemas.logout, logoutPortal)
router.get('/me', requireCustomer, getPortalProfile)
router.get('/accounts/:id/statement', requireCustomer, getPortalStatement)

export default router
