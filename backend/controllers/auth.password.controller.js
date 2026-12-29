import bcrypt from 'bcryptjs'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { Session } from '../models/Session.js'
import { User } from '../models/User.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { isLocked, recordFailure, clearFailures } from '../utils/loginLockout.js'
import { passwordStrengthError } from '../utils/passwordPolicy.js'
import { sendEmailOtp } from '../utils/mailer.js'
import {
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  generateOtpCode,
  getOtpTtlSeconds,
  hashOtpCode,
  isValidEmail,
  normalizeEmail,
  verifyOtpHash,
} from '../utils/otp.js'

const RESET_INTERVAL_MS = 24 * 60 * 60 * 1000

async function findActiveUserByEmail(email) {
  return User.findOne({
    $expr: {
      $and: [
        {
          $eq: [
            {
              $toLower: {
                $trim: { input: { $ifNull: ['$email', ''] } },
              },
            },
            normalizeEmail(email),
          ],
        },
        { $ne: ['$is_active', false] },
      ],
    },
  })
}

export async function sendPasswordResetOtp(req, res) {
  try {
    const target = normalizeEmail(req.body?.email)
    if (!target || !isValidEmail(target)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }

    const ttlSeconds = getOtpTtlSeconds()
    const user = await findActiveUserByEmail(target)
    if (!user) {
      return res.status(HTTP_STATUS.OK).json({
        message: 'If an active account exists for that email, a verification OTP has been sent.',
        expiresInSeconds: ttlSeconds,
        cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      })
    }

    const existing = await OtpChallenge.findOne({
      target,
      purpose: 'password_reset',
    })
      .sort({ created_at: -1 })
      .lean()

    // Inside the cooldown nothing new is sent, but the reply matches the unknown-email one.
    if (existing && Date.now() - new Date(existing.created_at).getTime() < OTP_RESEND_COOLDOWN_SECONDS * 1000) {
      return res.status(HTTP_STATUS.OK).json({
        message: 'If an active account exists for that email, a verification OTP has been sent.',
        expiresInSeconds: ttlSeconds,
        cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      })
    }

    const code = generateOtpCode()
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000)

    await OtpChallenge.deleteMany({
      target,
      purpose: 'password_reset',
    })

    const challenge = await OtpChallenge.create({
      channel: 'email',
      target,
      purpose: 'password_reset',
      code_hash: hashOtpCode({ code, target, purpose: 'password_reset' }),
      requested_by: user._id,
      expires_at: expiresAt,
    })

    sendEmailOtp({ to: target, code, purpose: 'password_reset', ttlSeconds }).catch((err) => {
      console.error('Password reset OTP email error:', err)
      return OtpChallenge.deleteOne({ _id: challenge._id }).catch(() => null)
    })

    return res.status(HTTP_STATUS.OK).json({
      message: 'If an active account exists for that email, a verification OTP has been sent.',
      expiresInSeconds: ttlSeconds,
      cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    })
  } catch (error) {
    console.error('Password reset OTP send error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to send password reset OTP.' })
  }
}

export async function resetPassword(req, res) {
  try {
    const target = normalizeEmail(req.body?.email)
    const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : ''
    const { newPassword, confirmPassword } = req.body ?? {}

    if (!target || !isValidEmail(target)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
    if (!/^\d{6}$/.test(otp)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Enter the 6-digit OTP sent to your email.' })
    }
    if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.NEW_PASSWORD_REQUIRED })
    }
    if (newPassword !== confirmPassword) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.AUTH.PASSWORDS_DO_NOT_MATCH })
    }
    const weakness = passwordStrengthError(newPassword)
    if (weakness) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: weakness })
    }

    const failureKey = `reset|${req.ip}|${target}`
    if (isLocked(failureKey)) {
      return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
        message: 'Too many failed OTP attempts. Please try again later.',
      })
    }
    // Counted before any await, so parallel guesses cannot slip past the limit.
    recordFailure(failureKey)

    const user = await findActiveUserByEmail(target)
    const challenge = user
      ? await OtpChallenge.findOne({
          target,
          purpose: 'password_reset',
          expires_at: { $gt: new Date() },
        }).sort({ created_at: -1 })
      : null

    if (!user || !challenge) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid or expired OTP.' })
    }

    // Count the guess on this code before checking it, the same as the email OTP check, so one code cannot be guessed from many addresses.
    const claimed = await OtpChallenge.findOneAndUpdate(
      { _id: challenge._id, attempts: { $lt: OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    )
    // Every bad-code reply is the same, so it does not show whether the account exists.
    if (!claimed) {
      await OtpChallenge.deleteOne({ _id: challenge._id })
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid or expired OTP.' })
    }

    const valid = verifyOtpHash({
      code: otp,
      target,
      purpose: 'password_reset',
      expectedHash: challenge.code_hash,
    })
    if (!valid) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid or expired OTP.' })
    }

    clearFailures(failureKey)
    // Told only to someone holding a valid code, so it does not reveal accounts to strangers.
    if (['Agent', 'Bank'].includes(user.role) && Date.now() - user.password_reset_at?.getTime() < RESET_INTERVAL_MS) {
      return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
        message: 'The password can be reset only once a day. Please try again later.',
      })
    }
    // Only the request that removes the code goes on, so parallel requests cannot reset twice.
    const { deletedCount } = await OtpChallenge.deleteOne({ _id: challenge._id })
    if (!deletedCount) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid or expired OTP.' })
    }

    user.password_hash = await bcrypt.hash(newPassword, 12)
    user.password_reset_at = new Date()
    user.set('audit_trail.modified_at', new Date())
    // Only the event is logged: never the password or its hash.
    const bankId = (await Agent.findOne({ user_id: user._id }).select('bank_id').lean())?.bank_id ?? null
    await withAuditTransaction(async (session) => {
      await user.save({ session })
      await AuditLog.create([{
        bank_id: bankId,
        collection_name: 'users',
        document_id: user._id,
        description: `Password reset with email OTP for ${user.userID}`,
        changed_field: 'password',
        updated_by: user._id,
      }], { session })
      // Revoke every login in the same transaction, so a failure leaves the old password and old logins as they were.
      await Session.deleteMany({ user_id: user._id }, { session })
    })

    return res.status(HTTP_STATUS.OK).json({ message: MESSAGES.AUTH.PASSWORD_RESET_SUCCESS })
  } catch (error) {
    console.error('Reset password error:', error)
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to reset password.' })
  }
}
