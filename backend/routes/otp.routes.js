import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { sendEmailOtpController, verifyEmailOtpController } from '../controllers/otp.controller.js'
import { requireAuth, requireRole } from '../middleware/auth.js'

const router = Router()

const otpRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many OTP requests. Please try again later.' },
})

router.use(requireAuth, requireRole('Superadmin', 'Bank', 'Agent'), otpRateLimiter)
router.post('/email/send', sendEmailOtpController)
router.post('/email/verify', verifyEmailOtpController)

export default router
