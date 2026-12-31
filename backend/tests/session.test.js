import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { login, logout } from '../controllers/auth.controller.js'
import { resetPassword, sendPasswordResetOtp } from '../controllers/auth.password.controller.js'
import { loginLimiter } from '../routes/auth.routes.js'
import { requireAuth } from '../middleware/auth.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { AuditLog } from '../models/AuditLog.js'
import { Session, SESSION_INACTIVITY_MS } from '../models/Session.js'
import { User } from '../models/User.js'
import { OTP_MAX_ATTEMPTS, hashOtpCode } from '../utils/otp.js'
import { chain, createMockRes } from './helpers.js'
import { stubTransactionSession } from './distributedLockStub.js'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_unit_tests'
process.env.OTP_SECRET = process.env.OTP_SECRET || 'test_otp_secret_for_unit_tests'
process.env.NODE_ENV = 'development'
process.env.OTP_DEV_LOG = 'true'


function makeChainableQuery(result) {
  const query = {
    select() { return query },
    lean: async () => result,
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject)
    },
  }
  return query
}

describe('session management', () => {
  beforeEach(() => {
    stubTransactionSession()
    // No linked bank, so the suspended-bank check lets these logins through.
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain(null))
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain(null))
  })
  afterEach(() => jest.restoreAllMocks())

  it('regenerates session ID on login and sets HttpOnly, Secure, SameSite=Strict cookies with 10m access and 7d refresh maxAge', async () => {
    const userId = new mongoose.Types.ObjectId()
    const oldSid = 'old_session_id_123'
    const oldToken = jwt.sign({ sub: String(userId), role: 'Bank', sid: oldSid }, process.env.JWT_SECRET)
    const passwordHash = await bcrypt.hash('ValidPass@1', 4)

    jest.spyOn(User, 'findOne').mockImplementation(async () => ({
      _id: userId,
      userID: 'agentuser',
      name: 'Agent One',
      email: 'agent@example.com',
      role: 'Bank',
      is_active: true,
      first_login_at: new Date(),
      password_hash: passwordHash,
      async save() { },
    }))

    stubTransactionSession()
    jest.spyOn(User, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    const deleteMock = jest.spyOn(Session, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))
    const createMock = jest.spyOn(Session, 'create').mockImplementation(async (doc) => doc)

    const req = {
      cookies: { accessToken: oldToken },
      body: { username: 'agentuser', password: 'ValidPass@1' },
    }
    const res = createMockRes()

    await login(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(deleteMock.mock.calls.length, 1)
    assert.deepEqual(deleteMock.mock.calls[0][0], { session_id: oldSid })
    assert.equal(createMock.mock.calls.length, 1)

    const createdSession = createMock.mock.calls[0][0][0]
    assert.notEqual(createdSession.session_id, oldSid)
    assert.equal(
      createdSession.expires_at.getTime() - createdSession.last_activity_at.getTime(),
      SESSION_INACTIVITY_MS,
    )

    for (const cookieName of ['accessToken', 'refreshToken']) {
      const c = res.cookies[cookieName]
      assert.ok(c, `Expected cookie ${cookieName}`)
      assert.equal(c.opts.httpOnly, true)
      assert.equal(c.opts.secure, true)
      assert.equal(c.opts.sameSite, 'strict')
      assert.equal(
        c.opts.maxAge,
        cookieName === 'refreshToken' ? 7 * 24 * 60 * 60 * 1000 : 10 * 60 * 1000,
      )
    }

    const decoded = jwt.verify(res.cookies.accessToken.val, process.env.JWT_SECRET)
    assert.equal(decoded.sid, createdSession.session_id)
  })

  it('rejects expired/destroyed sessions in requireAuth with 401 and slides active sessions', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const sid = 'active_sid_abc'
    const token = jwt.sign({ sub: userId, role: 'Bank', sid }, process.env.JWT_SECRET, { expiresIn: '10m' })

    jest.spyOn(User, 'findById').mockImplementation(() => makeChainableQuery({ _id: userId, is_active: true }))

    // 1. Active session slides expiry once its last write is over a minute old
    let calledNext = false
    const staleAt = new Date(Date.now() - 2 * 60 * 1000)
    const findMock = jest.spyOn(Session, 'findOne').mockImplementation(() =>
      makeChainableQuery({ session_id: sid, user_id: userId, last_activity_at: staleAt }))
    const slideMock = jest.spyOn(Session, 'updateOne').mockImplementation(async () => ({ modifiedCount: 1 }))
    const activeRes = createMockRes()
    await requireAuth({ cookies: { accessToken: token }, headers: {} }, activeRes, () => {
      calledNext = true
    })
    assert.equal(calledNext, true)
    assert.equal(findMock.mock.calls.length, 1)
    assert.equal(slideMock.mock.calls.length, 1)

    // 1b. A session written a few seconds ago is not written again
    findMock.mockImplementation(() =>
      makeChainableQuery({ session_id: sid, user_id: userId, last_activity_at: new Date() }),
    )
    await requireAuth({ cookies: { accessToken: token }, headers: {} }, createMockRes(), () => {})
    assert.equal(slideMock.mock.calls.length, 1)

    // 2. Expired / logged-out session returns 401 and clears cookies
    findMock.mockImplementation(() => makeChainableQuery(null))
    const expiredRes = createMockRes()
    let calledNextExpired = false
    await requireAuth({ cookies: { accessToken: token }, headers: {} }, expiredRes, () => {
      calledNextExpired = true
    })
    assert.equal(calledNextExpired, false)
    assert.equal(expiredRes.statusCode, 401)
    assert.equal(expiredRes.cleared.length, 2)
  })

  it('destroys server-side session and clears all cookies on logout', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const sid = 'logout_sid_xyz'
    const token = jwt.sign({ sub: userId, role: 'Agent', sid }, process.env.JWT_SECRET)

    stubTransactionSession()
    jest.spyOn(User, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    const deleteMock = jest.spyOn(Session, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))
    const req = { cookies: { accessToken: token } }
    const res = createMockRes()

    await logout(req, res)

    assert.equal(res.statusCode, 204)
    assert.equal(deleteMock.mock.calls.length, 1)
    assert.deepEqual(deleteMock.mock.calls[0][0], { session_id: sid })
    assert.deepEqual(
      res.cleared.map((c) => c.name),
      ['accessToken', 'refreshToken'],
    )
    for (const c of res.cleared) {
      assert.equal(c.opts.httpOnly, true)
      assert.equal(c.opts.secure, true)
      assert.equal(c.opts.sameSite, 'strict')
    }
  })

  it('sends an email OTP for password reset and requires a valid OTP to set the new password', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(() => makeChainableQuery(null))
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))
    const userId = new mongoose.Types.ObjectId()
    const email = 'user@example.com'
    let savedPasswordHash = null
    let userSaved = false
    const userDoc = {
      _id: userId,
      email,
      is_active: true,
      password_hash: 'old_hash',
      set() { },
      async save() {
        userSaved = true
        savedPasswordHash = this.password_hash
      },
    }

    jest.spyOn(User, 'findOne').mockImplementation(async () => userDoc)
    jest.spyOn(User, 'findOneAndUpdate').mockImplementation(async (_filter) => {
      return userDoc
    })
    jest.spyOn(User, 'updateOne').mockImplementation(async (_filter, update) => {
      if (update?.$set) Object.assign(userDoc, update.$set)
      return { modifiedCount: 1 }
    })
    jest.spyOn(OtpChallenge, 'findOne').mockImplementation(() => ({
      sort() { return this },
      lean: async () => null,
    }))
    jest.spyOn(OtpChallenge, 'deleteMany').mockImplementation(async () => ({ deletedCount: 0 }))
    const createChallengeMock = jest.spyOn(OtpChallenge, 'create').mockImplementation(async (doc) => doc)

    const verifyRes = createMockRes()
    await sendPasswordResetOtp({ body: { email } }, verifyRes)

    assert.equal(verifyRes.statusCode, 200)
    assert.equal(createChallengeMock.mock.calls.length, 1)
    assert.equal(createChallengeMock.mock.calls[0][0].purpose, 'password_reset')

    // Now test resetPassword with wrong OTP vs valid OTP
    const validCode = '123456'
    const challengeDoc = {
      _id: new mongoose.Types.ObjectId(),
      target: email,
      purpose: 'password_reset',
      code_hash: hashOtpCode({ code: validCode, target: email, purpose: 'password_reset' }),
      attempts: 0,
      async save() { },
    }

    jest.spyOn(OtpChallenge, 'findOneAndUpdate').mockImplementation(async () => ({ ...challengeDoc, attempts: 1 }))
    OtpChallenge.findOne.mockImplementation(() => ({
      sort: async () => challengeDoc,
    }))
    const deleteChallengeMock = jest.spyOn(OtpChallenge, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))
    const deleteSessionsMock = jest.spyOn(Session, 'deleteMany').mockImplementation(async () => ({ deletedCount: 1 }))

    stubTransactionSession()
    jest.spyOn(User, 'updateOne').mockImplementation(async (filter, change) => {
      userSaved = true
      savedPasswordHash = change.$set.password_hash
      return { matchedCount: 1 }
    })

    const badResetRes = createMockRes()
    await resetPassword(
      { body: { email, otp: '000000', newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' } },
      badResetRes,
    )
    assert.equal(badResetRes.statusCode, 400)
    assert.equal(userSaved, false)
    assert.equal(deleteChallengeMock.mock.calls.length, 0)

    const okResetRes = createMockRes()
    await resetPassword(
      { body: { email, otp: validCode, newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' } },
      okResetRes,
    )
    assert.equal(okResetRes.statusCode, 200)
    assert.equal(userSaved, true)
    assert.equal(await bcrypt.compare('NewPass@123', savedPasswordHash), true)
    assert.equal(deleteChallengeMock.mock.calls.length, 1)
    assert.equal(deleteSessionsMock.mock.calls.length, 1)
  })

  it('rate limits failed login attempts after 10 with 429, and does not count successful logins', async () => {
    // statusCode is the reply the login would send; the limiter reads it when the response finishes.
    const runLimiter = (statusCode) =>
      new Promise((resolve) => {
        const listeners = {}
        const req = {
          ip: '203.0.113.123',
          headers: {},
          app: { get: () => false },
        }
        const res = {
          statusCode: 200,
          headers: {},
          body: null,
          setHeader(k, v) { this.headers[k] = v },
          on(event, cb) { listeners[event] = cb },
          once(event, cb) { listeners[event] = cb },
          status(code) { this.statusCode = code; return this },
          json(payload) { this.body = payload; resolve({ statusCode: this.statusCode, nextCalled: false, body: payload }); return this },
          send(payload) { this.body = payload; resolve({ statusCode: this.statusCode, nextCalled: false, body: payload }); return this },
        }
        loginLimiter(req, res, async () => {
          res.statusCode = statusCode
          listeners.finish?.()
          await new Promise((done) => setImmediate(done))
          resolve({ statusCode: 200, nextCalled: true })
        })
      })

    for (let i = 0; i < 11; i++) {
      const r = await runLimiter(200)
      assert.equal(r.nextCalled, true, `Successful login ${i + 1} should pass`)
    }
    for (let i = 0; i < 10; i++) {
      const r = await runLimiter(401)
      assert.equal(r.nextCalled, true, `Failed login ${i + 1} should pass`)
    }

    const blocked = await runLimiter(401)
    assert.equal(blocked.nextCalled, false)
    assert.equal(blocked.statusCode, 429)
    assert.match(blocked.body.message, /Too many login attempts/i)
  })

  it('deletes the OtpChallenge when sendPasswordResetOtp fails to send the email', async () => {
    const userId = new mongoose.Types.ObjectId()
    const challengeId = new mongoose.Types.ObjectId()
    const email = 'retry@example.com'

    jest.spyOn(User, 'findOne').mockImplementation(async () => ({ _id: userId, email, is_active: true }))
    jest.spyOn(OtpChallenge, 'findOne').mockImplementation(() => ({
      sort() { return this },
      lean: async () => null,
    }))
    jest.spyOn(OtpChallenge, 'deleteMany').mockImplementation(async () => ({ deletedCount: 0 }))
    jest.spyOn(OtpChallenge, 'create').mockImplementation(async (doc) => ({ _id: challengeId, ...doc }))
    const deleteOneMock = jest.spyOn(OtpChallenge, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))

    const prevDevLog = process.env.OTP_DEV_LOG
    process.env.OTP_DEV_LOG = 'false'
    try {
      const res = createMockRes()
      await sendPasswordResetOtp({ body: { email } }, res)

      assert.equal(res.statusCode, 200)
      await new Promise((resolve) => setTimeout(resolve, 10))
      assert.equal(deleteOneMock.mock.calls.length, 1)
      assert.deepEqual(deleteOneMock.mock.calls[0][0], { _id: challengeId })
    } finally {
      process.env.OTP_DEV_LOG = prevDevLog
    }
  })

  it('locks one IP and email after 5 wrong reset codes, and burns the code so other addresses cannot keep guessing it', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(() => makeChainableQuery(null))
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))
    const email = 'brute-reset@example.com'
    const userDoc = {
      _id: new mongoose.Types.ObjectId(),
      email,
      is_active: true,
      password_hash: 'old_hash',
      audit_trail: {},
      set() {},
      async save() {},
    }
    const challenge = {
      _id: new mongoose.Types.ObjectId(),
      target: email,
      purpose: 'password_reset',
      code_hash: hashOtpCode({ code: '654321', target: email, purpose: 'password_reset' }),
      async save() {},
    }
    jest.spyOn(User, 'findOne').mockImplementation(async () => userDoc)
    jest.spyOn(OtpChallenge, 'findOne').mockImplementation(() => ({ sort: async () => challenge }))
    const deleteChallengeMock = jest.spyOn(OtpChallenge, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))
    jest.spyOn(Session, 'deleteMany').mockImplementation(async () => ({ deletedCount: 1 }))
    // Counts guesses on the code the way the database does: the sixth guess is refused.
    let guesses = 0
    jest.spyOn(OtpChallenge, 'findOneAndUpdate').mockImplementation(async () => {
      if (guesses >= OTP_MAX_ATTEMPTS) return null
      guesses += 1
      return { ...challenge, attempts: guesses }
    })

    const attacker = { ip: '203.0.113.50', body: { email, otp: '000000', newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' } }
    for (let i = 0; i < 5; i += 1) {
      const res = createMockRes()
      await resetPassword(attacker, res)
      assert.equal(res.statusCode, 400)
    }

    // The attacker's IP is now refused, even with the right code.
    const blockedRes = createMockRes()
    await resetPassword({ ...attacker, body: { ...attacker.body, otp: '654321' } }, blockedRes)
    assert.equal(blockedRes.statusCode, 429)
    assert.equal(deleteChallengeMock.mock.calls.length, 0)

    // The code is burned after its guesses run out: another address cannot keep guessing it.
    const otherIpRes = createMockRes()
    await resetPassword({ ip: '198.51.100.20', body: { ...attacker.body, otp: '654321' } }, otherIpRes)
    assert.equal(otherIpRes.statusCode, 400)
    assert.equal(deleteChallengeMock.mock.calls.length, 1)
  })

  it('locks one IP and user after 5 failed logins without locking the user for other IPs', async () => {
    const passwordHash = await bcrypt.hash('ValidPass@1', 4)
    const userDoc = {
      _id: new mongoose.Types.ObjectId(),
      userID: 'lockeduser',
      name: 'Locked User',
      email: 'locked@example.com',
      role: 'Agent',
      is_active: true,
      first_login_at: new Date(),
      password_hash: passwordHash,
      async save() {},
    }
    jest.spyOn(User, 'findOne').mockImplementation(async () => userDoc)

    // Attacker from one IP: the 5th wrong password is refused with 429.
    const attacker = { cookies: {}, ip: '203.0.113.7', body: { username: 'lockeduser', password: 'WrongPassword' } }
    let lastRes
    for (let i = 0; i < 5; i += 1) {
      lastRes = createMockRes()
      await login(attacker, lastRes)
    }
    assert.equal(lastRes.statusCode, 429)

    // The same IP is blocked, even with the correct password.
    const blockedRes = createMockRes()
    await login({ ...attacker, body: { username: 'lockeduser', password: 'ValidPass@1' } }, blockedRes)
    assert.equal(blockedRes.statusCode, 429)

    // The real user from another IP is not locked out.
    const otherRes = createMockRes()
    await login({ cookies: {}, ip: '198.51.100.9', body: { username: 'lockeduser', password: 'WrongPassword' } }, otherRes)
    assert.equal(otherRes.statusCode, 401)
  })
  it('locks one user after 20 failed logins from many IPs, even with the right password', async () => {
    const passwordHash = await bcrypt.hash('ValidPass@1', 4)
    jest.spyOn(User, 'findOne').mockImplementation(async () => ({
      _id: new mongoose.Types.ObjectId(),
      userID: 'acctuser',
      name: 'Account User',
      email: 'acct@example.com',
      role: 'Agent',
      is_active: true,
      first_login_at: new Date(),
      password_hash: passwordHash,
      async save() {},
    }))

    // Each wrong password comes from a new IP, so only the per-account limit can trip.
    let lastRes
    for (let i = 1; i <= 20; i += 1) {
      lastRes = createMockRes()
      await login({ cookies: {}, ip: `198.51.100.${i}`, body: { username: 'acctuser', password: 'WrongPassword' } }, lastRes)
    }
    assert.equal(lastRes.statusCode, 429)

    const fromNewIp = createMockRes()
    await login({ cookies: {}, ip: '192.0.2.50', body: { username: 'acctuser', password: 'ValidPass@1' } }, fromNewIp)
    assert.equal(fromNewIp.statusCode, 429)
  })
})
