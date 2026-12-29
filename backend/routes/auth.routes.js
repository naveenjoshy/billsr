import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import {
  checkUserIdAvailability,
  login,
  logout,
  me,
  refreshToken,
  setFirstPassword,
  updateProfile,
} from '../controllers/auth.controller.js'
import { resetPassword, sendPasswordResetOtp } from '../controllers/auth.password.controller.js'
import { requireAuth, requireAuthAllowPending, requireRole } from '../middleware/auth.js'
import { authSchemas } from '../middleware/requestSchemas.js'
import { normalizeEmail } from '../utils/otp.js'

const router = Router()
const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many password reset attempts. Please try again later.' },
})
// Caps reset codes per email across all addresses, which bounds how many guesses anyone can get in a day.
// Unknown emails are counted too, so the limit does not show which accounts exist.
export const passwordResetAccountLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  limit: 10,
  keyGenerator: (req) => normalizeEmail(req.body?.email),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many password reset attempts. Please try again later.' },
})
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  // Count only failed logins, so many agents behind one office or carrier address can still log in.
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many login attempts. Please try again later.' },
})

router.get('/check-userid', requireAuth, requireRole('Superadmin', 'Bank'), checkUserIdAvailability)
router.post('/login', loginLimiter, authSchemas.login, login)
router.post('/refresh', authSchemas.refresh, refreshToken)
router.post('/password-reset/send-otp', passwordResetLimiter, authSchemas.passwordResetVerify, passwordResetAccountLimiter, sendPasswordResetOtp)
router.post('/password-reset', passwordResetLimiter, authSchemas.passwordReset, resetPassword)
router.post('/logout', authSchemas.logout, logout)
router.get('/me', requireAuthAllowPending, me)
router.post('/first-login-password', requireAuthAllowPending, authSchemas.firstLoginPassword, setFirstPassword)
router.patch('/profile', requireAuth, authSchemas.updateProfile, updateProfile)
export default router