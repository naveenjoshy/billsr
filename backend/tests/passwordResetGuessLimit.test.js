import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { Agent } from '../models/Agent.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { User } from '../models/User.js'
import { resetPassword } from '../controllers/auth.password.controller.js'
import { OTP_MAX_ATTEMPTS, hashOtpCode } from '../utils/otp.js'
import { createMockRes } from './helpers.js'

process.env.OTP_SECRET = process.env.OTP_SECRET || 'test_otp_secret_for_unit_tests'

// Real replica set: the guess counter is read and written in the database.
let replSet
beforeAll(async () => {
  replSet = await startReplSet()
  await Promise.all([OtpChallenge.init(), User.init()])
}, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => jest.restoreAllMocks())
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})))
})

describe('password reset guess limit', () => {
  it('refuses the right code once its guesses are used up, and leaves the password alone', async () => {
    const email = 'reset@example.com'
    const user = await User.create({ userID: 'RST1', name: 'Reset User', role: 'Agent', email, password_hash: 'old-hash' })
    await OtpChallenge.create({
      channel: 'email',
      target: email,
      purpose: 'password_reset',
      code_hash: hashOtpCode({ code: '123456', target: email, purpose: 'password_reset' }),
      attempts: OTP_MAX_ATTEMPTS,
      requested_by: user._id,
      expires_at: new Date(Date.now() + 5 * 60 * 1000),
    })

    const res = createMockRes()
    await resetPassword(
      { ip: '203.0.113.9', body: { email, otp: '123456', newPassword: 'Stronger#Pass99', confirmPassword: 'Stronger#Pass99' } },
      res,
    )

    assert.equal(res.statusCode, 400)
    assert.equal((await User.findById(user._id).lean()).password_hash, 'old-hash')
    assert.equal(await OtpChallenge.countDocuments({ target: email }), 0)
  })

  it('counts a reset as the first password, so a new agent is not asked to set another', async () => {
    const email = 'newagent@example.com'
    const user = await User.create({ userID: 'NEW1', name: 'New Agent', role: 'Agent', email, password_hash: 'temp-hash' })
    const agentUpdate = jest.spyOn(Agent, 'updateOne')
    await OtpChallenge.create({
      channel: 'email',
      target: email,
      purpose: 'password_reset',
      code_hash: hashOtpCode({ code: '123456', target: email, purpose: 'password_reset' }),
      requested_by: user._id,
      expires_at: new Date(Date.now() + 5 * 60 * 1000),
    })

    const res = createMockRes()
    await resetPassword(
      { ip: '203.0.113.11', body: { email, otp: '123456', newPassword: 'Stronger#Pass99', confirmPassword: 'Stronger#Pass99' } },
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.ok((await User.findById(user._id).lean()).first_login_at)
    assert.equal(agentUpdate.mock.calls[0][1].password_reset_flag, false)
  })
})
