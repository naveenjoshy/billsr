import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { login, logout, resetPassword, sendPasswordResetOtp } from '../controllers/auth.controller.js'
import { loginLimiter } from '../routes/auth.routes.js'
import { requireAuth } from '../middleware/auth.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { Session, SESSION_INACTIVITY_MS } from '../models/Session.js'
import { User } from '../models/User.js'
import { hashOtpCode } from '../utils/otp.js'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_unit_tests'
process.env.OTP_SECRET = process.env.OTP_SECRET || 'test_otp_secret_for_unit_tests'
process.env.NODE_ENV = 'development'
process.env.OTP_DEV_LOG = 'true'

function createMockRes() {
  const cookies = {}
  const cleared = []
  return {
    statusCode: 200,
    body: null,
    cookies,
    cleared,
    cookie(name, val, opts) {
      cookies[name] = { val, opts }
      return this
    },
    clearCookie(name, opts) {
      cleared.push({ name, opts })
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
    end() {
      return this
    },
  }
}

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
  afterEach((t) => t.mock.restoreAll())

  it('regenerates session ID on login and sets HttpOnly, Secure, SameSite=Strict cookies with 10m access and 7d refresh maxAge', async (t) => {
    const userId = new mongoose.Types.ObjectId()
    const oldSid = 'old_session_id_123'
    const oldToken = jwt.sign({ sub: String(userId), role: 'Agent', sid: oldSid }, process.env.JWT_SECRET)
    const passwordHash = await bcrypt.hash('ValidPass@1', 4)

    t.mock.method(User, 'findOne', async () => ({
      _id: userId,
      userID: 'agentuser',
      name: 'Agent One',
      email: 'agent@example.com',
      role: 'Agent',
      is_active: true,
      first_login_at: new Date(),
      password_hash: passwordHash,
      async save() { },
    }))

    const deleteMock = t.mock.method(Session, 'deleteOne', async () => ({ deletedCount: 1 }))
    const createMock = t.mock.method(Session, 'create', async (doc) => doc)

    const req = {
      cookies: { accessToken: oldToken },
      body: { username: 'agentuser', password: 'ValidPass@1' },
    }
    const res = createMockRes()

    await login(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(deleteMock.mock.callCount(), 1)
    assert.deepEqual(deleteMock.mock.calls[0].arguments[0], { session_id: oldSid })
    assert.equal(createMock.mock.callCount(), 1)

    const createdSession = createMock.mock.calls[0].arguments[0]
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

  it('rejects expired/destroyed sessions in requireAuth with 401 and slides active sessions', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const sid = 'active_sid_abc'
    const token = jwt.sign({ sub: userId, role: 'Bank', sid }, process.env.JWT_SECRET, { expiresIn: '10m' })

    t.mock.method(User, 'findById', () => makeChainableQuery({ _id: userId, is_active: true }))

    // 1. Active session slides expiry once its last write is over a minute old
    let calledNext = false
    const staleAt = new Date(Date.now() - 2 * 60 * 1000)
    const findMock = t.mock.method(Session, 'findOne', () =>
      makeChainableQuery({ session_id: sid, user_id: userId, last_activity_at: staleAt }),
    )
    const slideMock = t.mock.method(Session, 'updateOne', async () => ({ modifiedCount: 1 }))
    const activeRes = createMockRes()
    await requireAuth({ cookies: { accessToken: token }, headers: {} }, activeRes, () => {
      calledNext = true
    })
    assert.equal(calledNext, true)
    assert.equal(findMock.mock.callCount(), 1)
    assert.equal(slideMock.mock.callCount(), 1)

    // 1b. A session written a few seconds ago is not written again
    findMock.mock.mockImplementation(() =>
      makeChainableQuery({ session_id: sid, user_id: userId, last_activity_at: new Date() }),
    )
    await requireAuth({ cookies: { accessToken: token }, headers: {} }, createMockRes(), () => {})
    assert.equal(slideMock.mock.callCount(), 1)

    // 2. Expired / logged-out session returns 401 and clears cookies
    findMock.mock.mockImplementation(() => makeChainableQuery(null))
    const expiredRes = createMockRes()
    let calledNextExpired = false
    await requireAuth({ cookies: { accessToken: token }, headers: {} }, expiredRes, () => {
      calledNextExpired = true
    })
    assert.equal(calledNextExpired, false)
    assert.equal(expiredRes.statusCode, 401)
    assert.equal(expiredRes.cleared.length, 2)
  })

  it('destroys server-side session and clears all cookies on logout', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const sid = 'logout_sid_xyz'
    const token = jwt.sign({ sub: userId, role: 'Agent', sid }, process.env.JWT_SECRET)

    const deleteMock = t.mock.method(Session, 'deleteOne', async () => ({ deletedCount: 1 }))
    const req = { cookies: { accessToken: token } }
    const res = createMockRes()

    await logout(req, res)

    assert.equal(res.statusCode, 204)
    assert.equal(deleteMock.mock.callCount(), 1)
    assert.deepEqual(deleteMock.mock.calls[0].arguments[0], { session_id: sid })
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

  it('sends an email OTP for password reset and requires a valid OTP to set the new password', async (t) => {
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

    t.mock.method(User, 'findOne', async () => userDoc)
    t.mock.method(User, 'findOneAndUpdate', async (_filter, update) => {
      if (update?.$inc?.failed_login_attempts) {
        userDoc.failed_login_attempts += update.$inc.failed_login_attempts
      }
      return userDoc
    })
    t.mock.method(User, 'updateOne', async (_filter, update) => {
      if (update?.$set) Object.assign(userDoc, update.$set)
      return { modifiedCount: 1 }
    })
    t.mock.method(OtpChallenge, 'findOne', () => ({
      sort() { return this },
      lean: async () => null,
    }))
    t.mock.method(OtpChallenge, 'deleteMany', async () => ({ deletedCount: 0 }))
    const createChallengeMock = t.mock.method(OtpChallenge, 'create', async (doc) => doc)

    const verifyRes = createMockRes()
    await sendPasswordResetOtp({ body: { email } }, verifyRes)

    assert.equal(verifyRes.statusCode, 200)
    assert.equal(createChallengeMock.mock.callCount(), 1)
    assert.equal(createChallengeMock.mock.calls[0].arguments[0].purpose, 'password_reset')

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

    OtpChallenge.findOne.mock.mockImplementation(() => ({
      sort: async () => challengeDoc,
    }))
    const deleteChallengeMock = t.mock.method(OtpChallenge, 'deleteOne', async () => ({ deletedCount: 1 }))
    const deleteSessionsMock = t.mock.method(Session, 'deleteMany', async () => ({ deletedCount: 1 }))
    t.mock.method(OtpChallenge, 'findOneAndUpdate', async () => ({ ...challengeDoc, attempts: 1 }))
    t.mock.method(User, 'findByIdAndUpdate', async () => {
      userDoc.reset_otp_attempts = (userDoc.reset_otp_attempts || 0) + 1
      return userDoc
    })

    const badResetRes = createMockRes()
    await resetPassword(
      { body: { email, otp: '000000', newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' } },
      badResetRes,
    )
    assert.equal(badResetRes.statusCode, 400)
    assert.equal(userDoc.password_hash, 'old_hash')
    assert.equal(userDoc.reset_otp_attempts, 1)

    const okResetRes = createMockRes()
    await resetPassword(
      { body: { email, otp: validCode, newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' } },
      okResetRes,
    )
    assert.equal(okResetRes.statusCode, 200)
    assert.equal(userSaved, true)
    assert.equal(await bcrypt.compare('NewPass@123', savedPasswordHash), true)
    assert.equal(deleteChallengeMock.mock.callCount(), 1)
    assert.equal(deleteSessionsMock.mock.callCount(), 1)
  })

  it('rate limits login attempts after 10 requests with 429', async () => {
    const runLimiter = () =>
      new Promise((resolve) => {
        const req = {
          ip: '203.0.113.99',
          headers: {},
          app: { get: () => false },
        }
        const res = {
          statusCode: 200,
          headers: {},
          body: null,
          setHeader(k, v) { this.headers[k] = v },
          status(code) { this.statusCode = code; return this },
          json(payload) { this.body = payload; resolve({ statusCode: this.statusCode, nextCalled: false, body: payload }); return this },
          send(payload) { this.body = payload; resolve({ statusCode: this.statusCode, nextCalled: false, body: payload }); return this },
        }
        loginLimiter(req, res, () => resolve({ statusCode: 200, nextCalled: true }))
      })

    for (let i = 0; i < 10; i++) {
      const r = await runLimiter()
      assert.equal(r.nextCalled, true, `Request ${i + 1} should pass`)
    }

    const blocked = await runLimiter()
    assert.equal(blocked.nextCalled, false)
    assert.equal(blocked.statusCode, 429)
    assert.match(blocked.body.message, /Too many login attempts/i)
  })

  it('deletes the OtpChallenge when sendPasswordResetOtp fails to send the email', async (t) => {
    const userId = new mongoose.Types.ObjectId()
    const challengeId = new mongoose.Types.ObjectId()
    const email = 'retry@example.com'

    t.mock.method(User, 'findOne', async () => ({ _id: userId, email, is_active: true }))
    t.mock.method(OtpChallenge, 'findOne', () => ({
      sort() { return this },
      lean: async () => null,
    }))
    t.mock.method(OtpChallenge, 'deleteMany', async () => ({ deletedCount: 0 }))
    t.mock.method(OtpChallenge, 'create', async (doc) => ({ _id: challengeId, ...doc }))
    const deleteOneMock = t.mock.method(OtpChallenge, 'deleteOne', async () => ({ deletedCount: 1 }))

    const prevDevLog = process.env.OTP_DEV_LOG
    process.env.OTP_DEV_LOG = 'false'
    try {
      const res = createMockRes()
      await sendPasswordResetOtp({ body: { email } }, res)

      assert.equal(res.statusCode, 200)
      await new Promise((resolve) => setTimeout(resolve, 10))
      assert.equal(deleteOneMock.mock.callCount(), 1)
      assert.deepEqual(deleteOneMock.mock.calls[0].arguments[0], { _id: challengeId })
    } finally {
      process.env.OTP_DEV_LOG = prevDevLog
    }
  })

  it('persists password-reset OTP failed attempts across resends and locks at 5 attempts', async (t) => {
    const userId = new mongoose.Types.ObjectId()
    const email = 'brute@example.com'
    const userDoc = {
      _id: userId,
      email,
      is_active: true,
      reset_otp_attempts: 4,
      reset_otp_locked_until: null,
      async save() {},
    }
    const freshChallenge = {
      _id: new mongoose.Types.ObjectId(),
      target: email,
      purpose: 'password_reset',
      code_hash: hashOtpCode({ code: '654321', target: email, purpose: 'password_reset' }),
      attempts: 0,
      async save() {},
    }

    t.mock.method(User, 'findOne', async () => userDoc)
    t.mock.method(User, 'findOneAndUpdate', async (_filter, update) => {
      if (update?.$inc?.failed_login_attempts) {
        userDoc.failed_login_attempts += update.$inc.failed_login_attempts
      }
      return userDoc
    })
    t.mock.method(User, 'updateOne', async (_filter, update) => {
      if (update?.$set) Object.assign(userDoc, update.$set)
      return { modifiedCount: 1 }
    })
    t.mock.method(OtpChallenge, 'findOne', () => ({ sort: async () => freshChallenge }))
    const deleteChallengeMock = t.mock.method(OtpChallenge, 'deleteOne', async () => ({ deletedCount: 1 }))
    const createChallengeMock = t.mock.method(OtpChallenge, 'create', async (doc) => doc)
    t.mock.method(OtpChallenge, 'findOneAndUpdate', async () => ({ ...freshChallenge, attempts: 1 }))
    t.mock.method(User, 'findByIdAndUpdate', async () => {
      userDoc.reset_otp_attempts += 1
      return userDoc
    })
    t.mock.method(User, 'updateOne', async (_filter, update) => {
      Object.assign(userDoc, update.$set)
      return { modifiedCount: 1 }
    })

    // 5th total wrong guess (even on a fresh challenge with attempts: 0) triggers 429 lockout
    const res = createMockRes()
    await resetPassword(
      { body: { email, otp: '000000', newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' } },
      res,
    )
    assert.equal(res.statusCode, 429)
    assert.equal(userDoc.reset_otp_attempts, 5)
    assert.ok(userDoc.reset_otp_locked_until > new Date())
    assert.equal(deleteChallengeMock.mock.callCount(), 1)

    // Subsequent sendPasswordResetOtp while locked does not create a new challenge
    const resendRes = createMockRes()
    await sendPasswordResetOtp({ body: { email } }, resendRes)
    assert.equal(resendRes.statusCode, 200)
    assert.equal(createChallengeMock.mock.callCount(), 0)
  })

  it('locks an account after 5 failed login attempts even across rotating IPs', async (t) => {
    const userId = new mongoose.Types.ObjectId()
    const passwordHash = await bcrypt.hash('ValidPass@1', 4)
    const userDoc = {
      _id: userId,
      userID: 'lockeduser',
      name: 'Locked User',
      email: 'locked@example.com',
      role: 'Agent',
      is_active: true,
      first_login_at: new Date(),
      password_hash: passwordHash,
      failed_login_attempts: 4,
      login_locked_until: null,
      async save() {},
    }

    t.mock.method(User, 'findOne', async () => userDoc)
    t.mock.method(User, 'findOneAndUpdate', async (_filter, update) => {
      if (update?.$inc?.failed_login_attempts) {
        userDoc.failed_login_attempts += update.$inc.failed_login_attempts
      }
      return userDoc
    })
    t.mock.method(User, 'updateOne', async (_filter, update) => {
      if (update?.$set) Object.assign(userDoc, update.$set)
      return { modifiedCount: 1 }
    })

    // 5th wrong password triggers per-account 429 lockout
    const failRes = createMockRes()
    await login({ cookies: {}, body: { username: 'lockeduser', password: 'WrongPassword' } }, failRes)
    assert.equal(failRes.statusCode, 429)
    assert.equal(userDoc.failed_login_attempts, 5)
    assert.ok(userDoc.login_locked_until > new Date())

    // Even the correct password is blocked while the account is locked
    const blockedRes = createMockRes()
    await login({ cookies: {}, body: { username: 'lockeduser', password: 'ValidPass@1' } }, blockedRes)
    assert.equal(blockedRes.statusCode, 429)
  })
})
