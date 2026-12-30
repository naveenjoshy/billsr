import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import request from 'supertest'
import { createApp } from '../app.js'
import { DeviceCredential } from '../models/DeviceCredential.js'
import { User } from '../models/User.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_unit_tests'

describe('biometric device sign-in', () => {
  let replSet
  const app = createApp()

  beforeAll(async () => {
    replSet = await startReplSet()
    // Indexes first: building one while a transaction writes the same new collection times out.
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  }, 60000)
  afterAll(async () => {
    await stopReplSet(replSet)
  })

  it('signs in with the device token until the password changes', async () => {
    const user = await User.create({
      userID: 'fieldagent', name: 'Field Agent', email: 'field@example.com', role: 'Agent',
      password_hash: await bcrypt.hash('ValidPass@1', 4), first_login_at: new Date(),
    })
    const login = await request(app).post('/api/auth/login').send({ username: 'fieldagent', password: 'ValidPass@1' })
    assert.equal(login.status, 200)
    const enrol = await request(app).post('/api/auth/device').set('Cookie', login.headers['set-cookie']).send({})
    assert.equal(enrol.status, 201)
    const { deviceToken } = enrol.body

    const stored = await DeviceCredential.findOne({ user_id: user._id }).lean()
    assert.notEqual(stored.token_hash, deviceToken)

    const again = await request(app).post('/api/auth/device/login').send({ deviceToken })
    assert.equal(again.status, 200)
    assert.ok(again.headers['set-cookie'].some((c) => c.startsWith('refreshToken=')))

    assert.equal((await request(app).post('/api/auth/device/login').send({ deviceToken: 'wrong' })).status, 401)

    await User.updateOne({ _id: user._id }, { password_hash: await bcrypt.hash('OtherPass@2', 4) })
    const stale = await request(app).post('/api/auth/device/login').send({ deviceToken })
    assert.equal(stale.status, 401)
    assert.equal(stale.body.code, 'DEVICE_CREDENTIAL_INVALID')
    assert.equal(await DeviceCredential.countDocuments(), 0)
  }, 30000)

  it('is closed to requests without a session', async () => {
    assert.equal((await request(app).post('/api/auth/device').send({})).status, 401)
    assert.equal(mongoose.connection.name, 'billsr_test')
  })
})
