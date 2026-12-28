import { describe, it, beforeAll, afterAll } from '@jest/globals'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import { issueEmailVerificationToken, verifyEmailVerificationToken } from '../utils/otp.js'

const originalSecret = process.env.JWT_SECRET
const originalOtpSecret = process.env.JWT_OTP_SECRET
beforeAll(() => {
  process.env.JWT_SECRET = 'login-signing-secret'
  delete process.env.JWT_OTP_SECRET
})
afterAll(() => {
  process.env.JWT_SECRET = originalSecret
  if (originalOtpSecret === undefined) delete process.env.JWT_OTP_SECRET
  else process.env.JWT_OTP_SECRET = originalOtpSecret
})

const claims = { email: 'agent@example.com', purpose: 'customer_email_change', requestedBy: 'user-1' }

describe('email verification tokens', () => {
  it('accepts a token it issued for the same email, purpose and user', () => {
    const token = issueEmailVerificationToken({ ...claims })
    assert.equal(verifyEmailVerificationToken(token, claims), true)
  })

  it('rejects a token with the same claims signed with the login secret', () => {
    const forged = jwt.sign(
      { type: 'email_otp_verified', target: claims.email, purpose: claims.purpose, sub: claims.requestedBy },
      process.env.JWT_SECRET,
      { expiresIn: '15m' },
    )
    assert.equal(verifyEmailVerificationToken(forged, claims), false)
  })
})
