import { HTTP_STATUS } from '../constants/httpConstants.js'
import { UPLOAD_PURPOSES, uploadImage } from '../utils/s3.js'

export async function uploadPhoto(req, res) {
  const purpose = req.body?.purpose
  if (!UPLOAD_PURPOSES.includes(purpose)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid upload purpose' })
  }
  if (!req.file) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Image file is required' })
  }
  const key = await uploadImage(purpose, req.file.buffer)
  if (!key) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'File is not a supported image' })
  }
  res.status(HTTP_STATUS.CREATED).json({ key })
}
