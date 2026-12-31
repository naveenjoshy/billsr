import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import request from 'supertest'
import { createApp } from '../app.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { DeviceCredential } from '../models/DeviceCredential.js'
import { User } from '../models/User.js'
import http from 'node:http'
import { io as connectClient } from 'socket.io-client'
import { closeSocket, initSocket } from '../realtime/socket.js'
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
    const owner = await User.create({ userID: 'bankadmin', name: 'Bank Admin', email: 'bank@example.com', role: 'Bank', password_hash: user.password_hash, first_login_at: new Date() })
    const bank = await Bank.create({ user_id: owner._id, bank_name: 'Test Bank', address: 'A', phone: '9000000000', license_expiry: new Date(Date.now() + 365 * 86400e3) })
    const agent = await Agent.create({ user_id: user._id, bank_id: bank._id, address: 'x', phone_no: '+919876500001', cash_holding_limit: 1000, cash_holding_days: 3 })
    const server = initSocket(http.createServer())
    const httpServer = server.httpServer
    await new Promise((resolve) => httpServer.listen(0, resolve))
    const owned = await request(app).post('/api/auth/login').send({ username: 'bankadmin', password: 'ValidPass@1' })
    const client = connectClient(`http://localhost:${httpServer.address().port}`, {
      transports: ['websocket'], forceNew: true, reconnection: false,
      extraHeaders: { Cookie: owned.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ') },
    })
    await new Promise((resolve, reject) => client.once('connect', resolve).once('connect_error', reject))
    const told = []
    client.on('agent:device_requested', (payload) => told.push(payload))
    const phone = 'a'.repeat(64)
    const signIn = (id = '') => request(app).post('/api/auth/login').set('X-Device-Id', id).send({ username: 'fieldagent', password: 'ValidPass@1' })
    // The web app sends no phone id and signs in with the password; fingerprint sign-in still needs the phone.
    assert.equal((await signIn()).status, 200)
    assert.equal((await signIn('not-a-phone-id')).body.code, 'DEVICE_REQUIRED')
    const waiting = await signIn(phone)
    assert.equal(waiting.status, 403)
    assert.equal(waiting.body.code, 'DEVICE_NOT_APPROVED')
    // The bank is told at once, and only once for the same phone.
    await signIn(phone)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(told.length, 1)
    assert.equal(told[0].agentId, String(agent._id))
    client.close()
    await closeSocket()
    const bankLogin = await request(app).post('/api/auth/login').send({ username: 'bankadmin', password: 'ValidPass@1' })
    const decide = (action, code) => request(app).post(`/api/bank/agents/${agent._id}/device`).set('Cookie', bankLogin.headers['set-cookie']).send({ action, code })
    const code = waiting.body.message.slice(-16)
    assert.equal((await decide('approve', '00000000')).status, 409)
    assert.equal((await decide('approve', code)).status, 200)
    const login = await signIn(phone)
    assert.equal(login.status, 200)
    // A browser sign-in cannot replace or remove the phone's fingerprint sign-in.
    const browser = await signIn()
    assert.equal((await request(app).post('/api/auth/device').set('Cookie', browser.headers['set-cookie']).send({})).status, 403)
    assert.equal((await request(app).delete('/api/auth/device').set('Cookie', browser.headers['set-cookie'])).status, 403)
    const enrol = await request(app).post('/api/auth/device').set('X-Device-Id', phone).set('Cookie', login.headers['set-cookie']).send({})
    assert.equal(enrol.status, 201)
    const { deviceToken } = enrol.body

    const stored = await DeviceCredential.findOne({ user_id: user._id }).lean()
    assert.notEqual(stored.token_hash, deviceToken)

    const again = await request(app).post('/api/auth/device/login').set('X-Device-Id', phone).send({ deviceToken })
    assert.equal(again.status, 200)
    assert.ok(again.headers['set-cookie'].some((c) => c.startsWith('refreshToken=')))

    assert.equal((await request(app).post('/api/auth/device/login').set('X-Device-Id', phone).send({ deviceToken: 'wrong' })).status, 401)

    assert.equal((await request(app).post('/api/auth/device/login').set('X-Device-Id', 'b'.repeat(64)).send({ deviceToken })).status, 403)
    assert.equal((await request(app).post('/api/auth/device/login').send({ deviceToken })).status, 403)

    // Removing the phone ends its fingerprint sign-in and its sessions.
    assert.equal((await decide('remove', code)).status, 200)
    assert.equal((await request(app).post('/api/auth/device/login').set('X-Device-Id', phone).send({ deviceToken })).status, 401)
    assert.equal((await request(app).get('/api/auth/me').set('Cookie', login.headers['set-cookie'])).status, 401)
    await signIn(phone)
    assert.equal((await decide('approve', code)).status, 200)
    const fresh = await signIn(phone)
    const { body: { deviceToken: second } } = await request(app).post('/api/auth/device').set('X-Device-Id', phone).set('Cookie', fresh.headers['set-cookie']).send({})

    await User.updateOne({ _id: user._id }, { password_hash: await bcrypt.hash('OtherPass@2', 4) })
    const stale = await request(app).post('/api/auth/device/login').set('X-Device-Id', phone).send({ deviceToken: second })
    assert.equal(stale.status, 401)
    assert.equal(stale.body.code, 'DEVICE_CREDENTIAL_INVALID')
    assert.equal(await DeviceCredential.countDocuments(), 0)
  }, 30000)

  it('is closed to requests without a session', async () => {
    assert.equal((await request(app).post('/api/auth/device').send({})).status, 401)
    assert.equal(mongoose.connection.name, 'billsr_test')
  })
})
