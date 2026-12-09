import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import { verifyEmailOtpController } from '../controllers/otp.controller.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { OTP_MAX_ATTEMPTS, hashOtpCode } from '../utils/otp.js'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_unit_tests'
process.env.OTP_SECRET = process.env.OTP_SECRET || 'test_otp_secret_for_unit_tests'

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
  }
}

describe('verifyEmailOtpController attempt cap', () => {
  afterEach(() => jest.restoreAllMocks())

  it('lets at most OTP_MAX_ATTEMPTS wrong guesses through when they arrive in parallel', async () => {
    const email = 'user@example.com'
    // Stands in for the database row: the attempt counter only moves through findOneAndUpdate.
    const row = {
      _id: 'challenge-1',
      attempts: 0,
      code_hash: hashOtpCode({ code: '123456', target: email, purpose: 'password_reset' }),
    }

    // findOne returns a snapshot, like a real read that happens before a concurrent write.
    jest.spyOn(OtpChallenge, 'findOne').mockImplementation(() => ({ sort: async () => ({ ...row, async save() {} }) }))
    jest.spyOn(OtpChallenge, 'findOneAndUpdate').mockImplementation(async () => {
      if (row.attempts >= OTP_MAX_ATTEMPTS) return null
      row.attempts += 1
      return { ...row }
    })
    jest.spyOn(OtpChallenge, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))
    jest.spyOn(OtpChallenge, 'deleteMany').mockImplementation(async () => ({ deletedCount: 0 }))

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => {
        const res = createMockRes()
        return verifyEmailOtpController(
          { auth: { sub: 'user-1' }, body: { email, purpose: 'password_reset', code: '000000' } },
          res,
        ).then(() => res)
      }),
    )

    const wrongCodeReplies = responses.filter((r) => r.statusCode === 400).length
    assert.equal(wrongCodeReplies, OTP_MAX_ATTEMPTS)
    assert.equal(row.attempts, OTP_MAX_ATTEMPTS)
  })
})
