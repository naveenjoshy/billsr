import { Router } from 'express'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { singleImageUpload } from '../middleware/upload.js'
import { uploadSchemas } from '../middleware/requestSchemas.js'
import { uploadPhoto } from '../controllers/upload.controller.js'

const router = Router()

router.post('/', requireAuth, requireRole('Agent', 'Bank'), singleImageUpload, uploadSchemas.uploadPhoto, uploadPhoto)

export default router
