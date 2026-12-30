import { jest, describe, it, expect, beforeAll, afterEach } from '@jest/globals'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { refreshToken } from '../controllers/auth.controller.js'
import { verifyTokenAndSession } from '../middleware/auth.js'
import { Agent } from '../models/Agent.js'
import { Session } from '../models/Session.js'
import { User } from '../models/User.js'
import { chain } from './helpers.js'
import { stubTransactionSession } from './distributedLockStub.js'


describe('token renewal keeps the old session briefly', () => {
  beforeAll(() => {
    process.env.JWT_SECRET ??= 'test-jwt-secret'
    process.env.NODE_ENV = 'test'
  })

  afterEach(() => jest.restoreAllMocks())

  it('shortens the old session instead of deleting it, so a second tab can still renew', async () => {
    const userId = new mongoose.Types.ObjectId()
    const refresh = jwt.sign(
      { sub: String(userId), role: 'Agent', sid: 'old_sid' },
      `${process.env.JWT_SECRET}_refresh`,
    )
    jest.spyOn(Session, 'findOne').mockImplementation(() => chain({ session_id: 'old_sid' }))
    jest.spyOn(User, 'findById').mockImplementation(() => ({
      select: async () => ({ _id: userId, userID: 'A1', name: 'Asha', email: 'a@x.test', role: 'Agent', is_active: true }),
    }))
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain(null))
    jest.spyOn(Session, 'create').mockImplementation(async (doc) => doc)
    const update = jest.spyOn(Session, 'updateOne').mockImplementation(async () => ({ matchedCount: 1, modifiedCount: 1 }))
    stubTransactionSession()
    const remove = jest.spyOn(Session, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))

    const res = {
      statusCode: 200,
      cookie() { return this },
      clearCookie() { return this },
      status(code) { this.statusCode = code; return this },
      json() { return this },
    }
    await refreshToken({ cookies: { refreshToken: refresh } }, res)

    expect(res.statusCode).toBe(200)
    expect(remove).not.toHaveBeenCalled()
    const [filter, change] = update.mock.calls[0]
    expect(filter).toEqual({ session_id: 'old_sid', superseded: { $ne: true } })
    expect(change.$set.expires_at.getTime()).toBeGreaterThan(Date.now())
    expect(change.$set.expires_at.getTime()).toBeLessThanOrEqual(Date.now() + 30 * 1000)
    expect(change.$set.superseded).toBe(true)
  })

  it('does not let a superseded session count as a login, so a request cannot extend it', async () => {
    const userId = new mongoose.Types.ObjectId()
    const token = jwt.sign({ sub: String(userId), role: 'Agent', sid: 'old_sid' }, process.env.JWT_SECRET)
    const find = jest.spyOn(Session, 'findOne').mockImplementation(() => chain(null))
    jest.spyOn(User, 'findById').mockImplementation(() => chain({ is_active: true }))

    const result = await verifyTokenAndSession(token, { touchSession: true })

    expect(result.errorStatus).toBe(401)
    expect(find.mock.calls[0][0]).toMatchObject({ superseded: { $ne: true } })
  })
})
