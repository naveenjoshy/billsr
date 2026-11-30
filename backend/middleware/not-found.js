import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'

/**
 * Fallback middleware for unmatched API routes.
 */
export function notFound(req, res) {
  res.status(HTTP_STATUS.NOT_FOUND).json({
    message: MESSAGES.GENERAL.NOT_FOUND,
  })
}
