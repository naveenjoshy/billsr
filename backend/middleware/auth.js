import jwt from 'jsonwebtoken'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Session, SESSION_COOKIE_OPTS, SESSION_INACTIVITY_MS } from '../models/Session.js'
import { User } from '../models/User.js'

const SESSION_TOUCH_MS = 60 * 1000

function authenticate({ allowPending }) {
  return async (req, res, next) => {
    const token =
      req.cookies?.accessToken ||
      req.headers.authorization?.replace(/^Bearer\s+/i, '')

    if (!token) {
      return res
        .status(HTTP_STATUS.UNAUTHORIZED)
        .json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
    }

    try {
      req.auth = jwt.verify(token, process.env.JWT_SECRET)
    } catch {
      return res
        .status(HTTP_STATUS.UNAUTHORIZED)
        .json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
    }

    // A pending token only proves initial password; it may do nothing but set the first password.
    if (req.auth.pwdPending && !allowPending) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        message: MESSAGES.AUTH.PASSWORD_CHANGE_REQUIRED,
        code: 'PASSWORD_CHANGE_REQUIRED',
      })
    }

    try {
      const user = await User.findById(req.auth.sub).select('is_active').lean()
      if (!user || !user.is_active || !req.auth.sid) {
        return res
          .status(HTTP_STATUS.UNAUTHORIZED)
          .json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
      }

      const now = new Date()
      const session = await Session.findOne({
        session_id: req.auth.sid,
        user_id: req.auth.sub,
        expires_at: { $gt: now },
      }).select('last_activity_at').lean()

      // shortcut: the session slides at most once a minute, so an idle user can be logged out up to a minute early; raise SESSION_TOUCH_MS if that matters.
      if (session && now - session.last_activity_at >= SESSION_TOUCH_MS) {
        await Session.updateOne(
          { session_id: req.auth.sid },
          { $set: { last_activity_at: now, expires_at: new Date(now.getTime() + SESSION_INACTIVITY_MS) } },
        )
      }

      if (!session) {
        res.clearCookie('accessToken', SESSION_COOKIE_OPTS)
        res.clearCookie('refreshToken', SESSION_COOKIE_OPTS)
        return res
          .status(HTTP_STATUS.UNAUTHORIZED)
          .json({ message: MESSAGES.AUTH.UNAUTHORIZED_ACCESS })
      }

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