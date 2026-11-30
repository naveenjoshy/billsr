import multer from 'multer'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { MAX_IMAGE_BYTES } from '../utils/s3.js'

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']

// Holds the file in memory for a single S3 PutObject; the 2 MB cap is enforced by multer.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (IMAGE_TYPES.includes(file.mimetype)) return cb(null, true)
    cb(new Error('Only image files (JPEG, PNG, GIF, WEBP) are allowed'))
  },
})

export function singleImageUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next()
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Image must be 2 MB or smaller' })
    }
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: err.message || 'Invalid upload' })
  })
}
