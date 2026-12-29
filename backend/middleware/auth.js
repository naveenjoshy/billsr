import jwt from 'jsonwebtoken'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Session, SESSION_COOKIE_OPTS, SESSION_INACTIVITY_MS } from '../models/Session.js'
import { User } from '../models/User.js'
import { bankAccessError } from '../utils/bankAccess.js'

const SESSION_TOUCH_MS = 60 * 1000

/**
 * Verifies a JWT access token against User.is_active and an active Session.
 * Returns { auth } on success or { errorStatus, errorMessage, errorCode? } on failure.
 */
export async function verifyTokenAndSession(token, { allowPending = false, touchSession = false } = {}) {
  if (!token) {
    return { errorStatus: HTTP_STATUS.UNAUTHORIZED, errorMessage: MESSAGES.AUTH.UNAUTHORIZED_ACCESS }
  }

  let decoded
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET)
  } catch {
    return { errorStatus: HTTP_STATUS.UNAUTHORIZED, errorMessage: MESSAGES.AUTH.UNAUTHORIZED_ACCESS }
  }

  const now = new Date()
  const [user, session] = await Promise.all([
    User.findById(decoded.sub).select('is_active').lean(),
    Session.findOne({
      session_id: decoded.sid,
      user_id: decoded.sub,
      expires_at: { $gt: now },
      superseded: { $ne: true },
    }).select('last_activity_at').lean(),
  ])

  const error = loginError(decoded, user, session, { allowPending })
  if (error) return error

  const blocked = await bankAccessError(decoded.sub, decoded.role)
  if (blocked) return blocked

  // shortcut: the session slides at most once a minute, so an idle user can be logged out up to a minute early; raise SESSION_TOUCH_MS if that matters.
  if (touchSession && now - session.last_activity_at >= SESSION_TOUCH_MS) {
    await Session.updateOne(
      { session_id: decoded.sid },
      { $set: { last_activity_at: now, expires_at: new Date(now.getTime() + SESSION_INACTIVITY_MS) } },
    )
  }

  return { auth: decoded }
}

// The rules a login token must pass, given the user and session it names. Returns the error to send, or null.
// Shared by request checks and the socket recheck, so the two cannot drift apart.
export function loginError(decoded, user, session, { allowPending = false } = {}) {
  if (decoded.pwdPending && !allowPending) {
    return {
      errorStatus: HTTP_STATUS.FORBIDDEN,
      errorMessage: MESSAGES.AUTH.PASSWORD_CHANGE_REQUIRED,
      errorCode: 'PASSWORD_CHANGE_REQUIRED',
    }
  }
  if (!user || !user.is_active || !decoded.sid) {
    return { errorStatus: HTTP_STATUS.UNAUTHORIZED, errorMessage: MESSAGES.AUTH.UNAUTHORIZED_ACCESS }
  }
  if (!session) {
    return {
      errorStatus: HTTP_STATUS.UNAUTHORIZED,
      errorMessage: MESSAGES.AUTH.UNAUTHORIZED_ACCESS,
      clearCookies: true,
    }
  }
  return null
}

function authenticate({ allowPending }) {
  return async (req, res, next) => {
    const token =
      req.cookies?.accessToken ||
      req.headers.authorization?.replace(/^Bearer\s+/i, '')

    try {
      const result = await verifyTokenAndSession(token, { allowPending, touchSession: true })
      if (result.errorStatus) {
        if (result.clearCookies) {
          res.clearCookie('accessToken', SESSION_COOKIE_OPTS)
          res.clearCookie('refreshToken', SESSION_COOKIE_OPTS)
        }
        return res.status(result.errorStatus).json({
          message: result.errorMessage,
          ...(result.errorCode ? { code: result.errorCode } : {}),
        })
      }

      req.auth = result.auth

      if (req.cookies?.accessToken) {
        res.cookie('accessToken', req.cookies.accessToken, {
          ...SESSION_COOKIE_OPTS,
          maxAge: SESSION_INACTIVITY_MS,
        })
      }
    } catch {
      return res
        .status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
        .json({ message: MESSAGES.GENERAL.SERVER_ERROR })
    }

    next()
  }
}

export const requireAuth = authenticate({ allowPending: false })
export const requireAuthAllowPending = authenticate({ allowPending: true })

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.auth?.role)
    ? next()
    : res.status(HTTP_STATUS.FORBIDDEN).json({ message: MESSAGES.AUTH.ACCESS_FORBIDDEN })