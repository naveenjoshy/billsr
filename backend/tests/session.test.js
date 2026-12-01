import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { login, logout } from '../controllers/auth.controller.js'
import { requireAuth } from '../middleware/auth.js'
import { Session, SESSION_INACTIVITY_MS } from '../models/Session.js'
import { User } from '../models/User.js'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_unit_tests'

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

  it('regenerates session ID on login and sets HttpOnly, Secure, SameSite=Strict cookies with 10m maxAge', async (t) => {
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
      async save() {},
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

    for (const cookieName of ['accessToken', 'token', 'refreshToken']) {
      const c = res.cookies[cookieName]
      assert.ok(c, `Expected cookie ${cookieName}`)
      assert.equal(c.opts.httpOnly, true)
      assert.equal(c.opts.secure, true)
      assert.equal(c.opts.sameSite, 'strict')
      assert.equal(c.opts.maxAge, 10 * 60 * 1000)
    }

    const decoded = jwt.verify(res.cookies.accessToken.val, process.env.JWT_SECRET)
    assert.equal(decoded.sid, createdSession.session_id)
  })

  it('rejects expired/destroyed sessions in requireAuth with 401 and slides active sessions', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const sid = 'active_sid_abc'
    const token = jwt.sign({ sub: userId, role: 'Bank', sid }, process.env.JWT_SECRET, { expiresIn: '10m' })

    t.mock.method(User, 'findById', () => makeChainableQuery({ _id: userId, is_active: true }))

    // 1. Active session slides expiry
    let calledNext = false
    const slideMock = t.mock.method(Session, 'findOneAndUpdate', () =>
      makeChainableQuery({ session_id: sid, user_id: userId }),
    )
    const activeRes = createMockRes()
    await requireAuth({ cookies: { accessToken: token }, headers: {} }, activeRes, () => {
      calledNext = true
    })
    assert.equal(calledNext, true)
    assert.equal(slideMock.mock.callCount(), 1)

    // 2. Expired / logged-out session returns 401 and clears cookies
    slideMock.mock.mockImplementation(() => makeChainableQuery(null))
    const expiredRes = createMockRes()
    let calledNextExpired = false
    await requireAuth({ cookies: { accessToken: token }, headers: {} }, expiredRes, () => {
      calledNextExpired = true
    })
    assert.equal(calledNextExpired, false)
    assert.equal(expiredRes.statusCode, 401)
    assert.equal(expiredRes.cleared.length, 3)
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
      ['accessToken', 'refreshToken', 'token'],
    )
    for (const c of res.cleared) {
      assert.equal(c.opts.httpOnly, true)
      assert.equal(c.opts.secure, true)
      assert.equal(c.opts.sameSite, 'strict')
    }
  })
})
