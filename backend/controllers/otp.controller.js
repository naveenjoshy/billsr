import { HTTP_STATUS } from '../constants/httpConstants.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { sendEmailOtp } from '../utils/mailer.js'
import {
  OTP_MAX_ATTEMPTS,
  OTP_PURPOSES,
  OTP_RESEND_COOLDOWN_SECONDS,
  generateOtpCode,
  getOtpTtlSeconds,
  hashOtpCode,
  isValidEmail,
  issueEmailVerificationToken,
  normalizeEmail,
  verifyOtpHash,
} from '../utils/otp.js'

export async function sendEmailOtpController(req, res) {
  try {
    const { email, purpose } = req.body ?? {}
    const target = normalizeEmail(email)

    if (!target || !isValidEmail(target)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
    if (!OTP_PURPOSES.includes(purpose)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid OTP verification purpose.' })
    }

    const existing = await OtpChallenge.findOne({
      requested_by: req.auth.sub,
      target,
      purpose,
    })
      .sort({ created_at: -1 })
      .lean()

    if (existing) {
      const elapsedSec = Math.floor((Date.now() - new Date(existing.created_at).getTime()) / 1000)
      if (elapsedSec < OTP_RESEND_COOLDOWN_SECONDS) {
        const waitSec = OTP_RESEND_COOLDOWN_SECONDS - elapsedSec
        return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
          message: `Please wait ${waitSec}s before requesting another OTP.`,
          retryAfterSeconds: waitSec,
        })
      }
    }

    const code = generateOtpCode()
    const ttlSeconds = getOtpTtlSeconds()
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000)

    await OtpChallenge.deleteMany({
      requested_by: req.auth.sub,
      target,
      purpose,
    })

    const challenge = await OtpChallenge.create({
      channel: 'email',
      target,
      purpose,
      code_hash: hashOtpCode({ code, target, purpose }),
      requested_by: req.auth.sub,
      expires_at: expiresAt,
    })

    let result
    try {
      result = await sendEmailOtp({ to: target, code, purpose, ttlSeconds })
    } catch (error) {
      // A code that never went out must not make the user wait before asking again.
      await OtpChallenge.deleteOne({ _id: challenge._id }).catch(() => null)
      throw error
    }

    res.json({
      message: result.devMode
        ? 'Verification OTP logged to server console (SMTP not configured).'
        : `Verification code sent to ${target}.`,
      expiresInSeconds: ttlSeconds,
      cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      devMode: result.devMode,
    })
  } catch (error) {
    console.error('sendEmailOtpController error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      message: 'Unable to send verification email.',
    })
  }
}

export async function verifyEmailOtpController(req, res) {
  try {
    const { email, purpose, code } = req.body ?? {}
    const target = normalizeEmail(email)

    if (!target || !isValidEmail(target)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
    if (!OTP_PURPOSES.includes(purpose)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid OTP verification purpose.' })
    }
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Enter the 6-digit verification code.' })
    }

    const challenge = await OtpChallenge.findOne({
      requested_by: req.auth.sub,
      target,
      purpose,
      expires_at: { $gt: new Date() },
    }).sort({ created_at: -1 })

    if (!challenge) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'OTP expired or not found. Please request a new code.',
      })
    }

    // Count the attempt in the database before checking the code, so parallel guesses cannot all pass.
    const claimed = await OtpChallenge.findOneAndUpdate(
      { _id: challenge._id, attempts: { $lt: OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    )
    if (!claimed) {
      await OtpChallenge.deleteOne({ _id: challenge._id })
      return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
        message: 'Too many invalid attempts. Please request a new OTP.',
      })
    }

    const valid = verifyOtpHash({
      code: code.trim(),
      target,
      purpose,
      expectedHash: challenge.code_hash,
    })

    if (!valid) {
      const remaining = Math.max(0, OTP_MAX_ATTEMPTS - claimed.attempts)
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: remaining > 0
          ? `Invalid OTP code. ${remaining} attempt(s) remaining.`
          : 'Too many invalid attempts. Please request a new OTP.',
      })
    }

    await OtpChallenge.deleteMany({
      requested_by: req.auth.sub,
      target,
      purpose,
    })

    const verificationToken = issueEmailVerificationToken({
      email: target,
      purpose,
      requestedBy: req.auth.sub,
    })

    res.json({
      verified: true,
      email: target,
      verificationToken,
    })
  } catch (error) {
    console.error('verifyEmailOtpController error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to verify OTP.' })
  }
}
