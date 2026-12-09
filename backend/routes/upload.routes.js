import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { singleImageUpload } from '../middleware/upload.js'
import { uploadSchemas } from '../middleware/requestSchemas.js'
import { uploadPhoto } from '../controllers/upload.controller.js'

const router = Router()

// Counted per user, not per IP, since many agents in one bank office share an address. Runs before the file is read.
export const uploadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => String(req.auth?.sub),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many photo uploads. Please try again later.' },
})

router.post('/', requireAuth, requireRole('Agent', 'Bank'), uploadRateLimiter, singleImageUpload, uploadSchemas.uploadPhoto, uploadPhoto)

export default router
