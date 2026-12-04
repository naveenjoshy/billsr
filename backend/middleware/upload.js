import multer from 'multer'
import { HTTP_STATUS } from '../constants/httpConstants.js'
import { MAX_IMAGE_BYTES } from '../utils/s3.js'

// File-start bytes for each allowed type. The declared mimetype alone is client-controlled.
const MAGIC = {
  'image/jpeg': (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/gif': (b) => b.subarray(0, 4).toString('latin1') === 'GIF8',
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
}
const IMAGE_TYPES = Object.keys(MAGIC)

export const hasImageSignature = (mimetype, buffer) => Boolean(MAGIC[mimetype]?.(buffer))

const INVALID_FILE_TYPE_MSG = 'Only image files (JPEG, PNG, GIF, WEBP) are allowed'

// Holds the file in memory for a single S3 PutObject; the 2 MB cap is enforced by multer.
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
    if (!err && req.file && !hasImageSignature(req.file.mimetype, req.file.buffer)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: INVALID_FILE_TYPE_MSG })
    }
    if (!err) return next()
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Image must be 2 MB or smaller' })
    }
    const safeMessage = err.message === INVALID_FILE_TYPE_MSG ? INVALID_FILE_TYPE_MSG : 'Invalid upload'
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: safeMessage })
  })
}
