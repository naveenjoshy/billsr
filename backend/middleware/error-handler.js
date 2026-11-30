import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'

/**
 * Global Express error-handling middleware.
 */
export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err)
  }

  const isJsonParseError =
    err?.type === 'entity.parse.failed' ||
    (err instanceof SyntaxError && err?.status === HTTP_STATUS.BAD_REQUEST)

  const statusCode = isJsonParseError
    ? HTTP_STATUS.BAD_REQUEST
    : Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
      ? err.statusCode
      : Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
        ? err.status
        : HTTP_STATUS.INTERNAL_SERVER_ERROR

  if (statusCode >= HTTP_STATUS.INTERNAL_SERVER_ERROR) {
    console.error('Unhandled API error:', err)
  }

  const message = isJsonParseError
    ? 'Invalid JSON payload'
    : statusCode >= HTTP_STATUS.INTERNAL_SERVER_ERROR
      ? MESSAGES.GENERAL.SERVER_ERROR
      : err?.message || MESSAGES.GENERAL.SERVER_ERROR

  return res.status(statusCode).json({ message })
}
