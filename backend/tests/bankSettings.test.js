import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import request from 'supertest'
import { createApp } from '../app.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { User } from '../models/User.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

let replSet
const env = { ...process.env }
beforeAll(async () => {
  process.env.JWT_SECRET ??= 'test-jwt-secret'
  replSet = await startReplSet()
}, 120000)
afterAll(async () => {
  process.env = env
  await stopReplSet(replSet)
})

it('lets a bank read its licence and save its own default agent limits', async () => {
  const app = createApp()
  const password_hash = await bcrypt.hash('ValidPass@1', 4)
  const owner = await User.create({ userID: 'bankadmin', name: 'Admin', email: 'admin@example.com', password_hash, role: 'Bank', first_login_at: new Date() })
  const make = (user_id, bank_name) => Bank.create({ user_id, bank_name, address: 'A', phone: '9000000000', license_expiry: new Date(Date.now() + 30 * 86400e3) })
  const bank = await make(owner._id, 'Mine')
  const other = await make(new mongoose.Types.ObjectId(), 'Other')
  const login = await request(app).post('/api/auth/login').send({ username: 'bankadmin', password: 'ValidPass@1' })
  const as = (req) => req.set('Cookie', login.headers['set-cookie'])

  const before = await as(request(app).get('/api/bank/settings'))
  assert.equal(before.body.bank.name, 'Mine')
  assert.equal(before.body.bank.status, 'active')
  assert.deepEqual(before.body.agentDefaults, { cash_holding_limit: null, cash_holding_days: null })

  const save = (body) => as(request(app).put('/api/bank/agent-defaults')).send(body)
  assert.equal((await save({ cash_holding_limit: -1, cash_holding_days: 2 })).status, 400)
  assert.equal((await save({ cash_holding_limit: 5000, cash_holding_days: 2.5 })).status, 400)
  assert.equal((await save({ cash_holding_limit: 5000, cash_holding_days: 2, bank_name: 'x' })).status, 400)
  assert.equal((await save({ cash_holding_limit: 5000, cash_holding_days: 2 })).status, 200)

  const after = await as(request(app).get('/api/bank/settings'))
  assert.deepEqual(after.body.agentDefaults, { cash_holding_limit: 5000, cash_holding_days: 2 })
  assert.equal((await Bank.findById(other._id).lean()).agent_defaults?.cash_holding_limit, undefined)
  assert.equal(await AuditLog.countDocuments({ bank_id: bank._id, changed_field: 'agent_defaults' }), 1)
})
