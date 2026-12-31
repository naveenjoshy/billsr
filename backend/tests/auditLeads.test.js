import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import request from 'supertest'
import { createApp } from '../app.js'
import { confirmHandover } from '../controllers/agent.handover.controller.js'
import { Agent } from '../models/Agent.js'
import { Session } from '../models/Session.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_unit_tests'

const app = createApp()
let replSet
beforeAll(async () => {
  replSet = await startReplSet()
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
}, 60000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => jest.restoreAllMocks())

it('opens no session when the password is reset while the sign-in is in flight', async () => {
  const user = await User.create({
    userID: 'racer', name: 'Racer', email: 'racer@example.com', role: 'Bank',
    password_hash: await bcrypt.hash('ValidPass@1', 4), first_login_at: new Date(),
  })
  const compare = bcrypt.compare.bind(bcrypt)
  jest.spyOn(bcrypt, 'compare').mockImplementationOnce(async (...args) => {
    const matches = await compare(...args)
    await User.updateOne({ _id: user._id }, { $set: { password_hash: 'changed' } })
    return matches
  })
  const res = await request(app).post('/api/auth/login').send({ username: 'racer', password: 'ValidPass@1' })
  assert.equal(res.status, 401)
  assert.equal(await Session.countDocuments({ user_id: user._id }), 0)
})

it('refuses an empty handover, and an older one never moves the handed-over date back', async () => {
  const userId = new mongoose.Types.ObjectId()
  const handedOver = new Date('2026-06-30T18:29:59.999Z')
  const agent = await Agent.create({
    user_id: userId, bank_id: new mongoose.Types.ObjectId(), address: 'x', phone_no: '+919876500002',
    cash_holding_limit: 1000, cash_holding_days: 3, last_handover_date: handedOver,
  })
  const confirm = async (day) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(body) { this.body = body; return this } }
    await confirmHandover({ auth: { sub: String(userId) }, body: { fromDate: day, toDate: day } }, res)
    return res
  }
  const pointer = async () => (await Agent.findById(agent._id).lean()).last_handover_date

  assert.equal((await confirm('2000-01-01')).statusCode, 400)
  assert.deepEqual(await pointer(), handedOver)

  await Transaction.collection.insertOne({
    agent_id: agent._id, customer_id: new mongoose.Types.ObjectId(), transact_type: 'D', transact_mode: 'C',
    transact_amt: mongoose.Types.Decimal128.fromString('50'), transaction_status: 'A', handover_status: 'pending',
    collect_date: new Date('2026-01-05T06:00:00Z'), created_at: new Date('2026-01-05T06:00:00Z'),
  })
  const older = await confirm('2026-01-05')
  assert.equal(older.statusCode, 200, JSON.stringify(older.body))
  assert.deepEqual(await pointer(), handedOver)
})
