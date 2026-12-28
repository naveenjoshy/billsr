import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { sendEmailOtpController, verifyEmailOtpController } from '../controllers/otp.controller.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { otpSchemas } from '../middleware/requestSchemas.js'

const router = Router()

// Counted per user, not per IP, since agents in one branch share an address (same rule as the photo upload limit).
const otpRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => String(req.auth?.sub),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many OTP requests. Please try again later.' },
})

router.use(requireAuth, requireRole('Superadmin', 'Bank', 'Agent'), otpRateLimiter)
router.post('/email/send', otpSchemas.sendEmail, sendEmailOtpController)
router.post('/email/verify', otpSchemas.verifyEmail, verifyEmailOtpController)

export default router
