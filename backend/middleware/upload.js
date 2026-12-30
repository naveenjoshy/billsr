import multer from 'multer'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { MAX_IMAGE_BYTES, sniffImageMime } from '../utils/s3.js'

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']

const INVALID_FILE_TYPE_MSG = 'Only image files (JPEG, PNG, GIF, WEBP) are allowed'

// Holds the file in memory for a single S3 PutObject; the 10 MB cap is enforced by multer.
// Checked against the upload itself, not the label the browser sends.
export const isRealImage = (buffer, mimetype) => sniffImageMime(buffer) === mimetype

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (IMAGE_TYPES.includes(file.mimetype)) return cb(null, true)
    cb(new Error(INVALID_FILE_TYPE_MSG))
  },
})

export function singleImageUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) {
      if (req.file && !isRealImage(req.file.buffer, req.file.mimetype)) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: INVALID_FILE_TYPE_MSG })
      }
      return next()
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Image must be 10 MB or smaller' })
    }
    const safeMessage = err.message === INVALID_FILE_TYPE_MSG ? INVALID_FILE_TYPE_MSG : 'Invalid upload'
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: safeMessage })
  })
}
