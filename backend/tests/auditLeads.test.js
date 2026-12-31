import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import request from 'supertest'
import { createApp } from '../app.js'
import { confirmHandover } from '../controllers/agent.handover.controller.js'
import { setFirstPassword } from '../controllers/auth.controller.js'
import { setAgentDevice } from '../controllers/bank.agents.controller.js'
import { approveAgentUpdate, rejectAgentUpdate } from '../controllers/bank.agent.updates.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerLoginLimit } from '../models/CustomerLoginLimit.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { deviceCode } from '../utils/deviceApproval.js'
import { hashOtpCode } from '../utils/otp.js'
import { recordRefusedOffline } from '../utils/refusedOffline.js'
import { EventEmitter } from 'node:events'
import { Agent } from '../models/Agent.js'
import { Session } from '../models/Session.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_unit_tests'
process.env.OTP_SECRET ??= 'test-otp-secret'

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

const id = () => new mongoose.Types.ObjectId()
const reply = () => ({ statusCode: 200, cookie() { return this }, status(code) { this.statusCode = code; return this }, json(body) { this.body = body; return this } })
const makeAgent = (fields) => Agent.create({ user_id: id(), bank_id: id(), address: 'x', phone_no: '+919876500003', cash_holding_limit: 1000, cash_holding_days: 3, ...fields })
const makeBank = async () => {
  const owner = id()
  const bank = await Bank.create({ user_id: owner, bank_name: `Bank ${owner}`, address: 'A', phone: '9000000000', license_expiry: new Date(Date.now() + 365 * 86400e3) })
  return { bank, auth: { sub: String(owner) } }
}
const seedCode = (target, requester) => OtpChallenge.create({
  target, requester, purpose: 'customer_login',
  code_hash: hashOtpCode({ code: '123456', target, purpose: 'customer_login' }),
  expires_at: new Date(Date.now() + 60000),
})

it('treats a JSON cookie as no cookie, so it cannot touch another browser\'s code', async () => {
  const email = 'cookie@example.com'
  await Customer.create({ agent_id: id(), bank_id: id(), name: 'Meera', phone: '9000000000', status: 'A', account_no: 'C1', email, email_verified: true })
  await seedCode(email, 'a'.repeat(32))
  const cookie = `customerCode=${encodeURIComponent('j:{"$ne":null}')}`
  jest.spyOn(console, 'error').mockImplementation(() => {})
  await request(app).post('/api/customer/otp/send').set('Cookie', cookie).send({ email })
  for (let i = 0; i < 6; i += 1) await request(app).post('/api/customer/otp/verify').set('Cookie', cookie).send({ email, code: '000000' })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const left = await OtpChallenge.findOne({ target: email, requester: 'a'.repeat(32) }).lean()
  assert.equal(left?.attempts, 0)
})

it('keeps code limits apart for a | email, and lets a new address past busy ones', async () => {
  const proxied = createApp()
  proxied.set('trust proxy', 1)
  const email = 'busy@example.com'
  const send = (ip, to = email) => request(proxied).post('/api/customer/otp/send').set('X-Forwarded-For', ip).send({ email: to })
  const cool = () => CustomerLoginLimit.updateMany({}, { $set: { sent_at: new Date(Date.now() - 2 * 60000) } })
  for (let i = 0; i < 4; i += 1) { await send('203.0.113.50', `${email}|198.51.100.9`); await cool() }
  assert.equal((await send('198.51.100.9')).status, 200)
  for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
    for (let i = 0; i < 4; i += 1) { await cool(); await send(ip) }
  }
  await cool()
  assert.equal((await send('203.0.113.1')).status, 429)
  assert.equal((await send('198.51.100.10')).status, 200)
})

it('sets no first password once the sign-in that asked has been revoked', async () => {
  const user = await User.create({ userID: 'newbie', name: 'New', email: 'new@example.com', role: 'Bank', password_hash: await bcrypt.hash('TempPass@1', 4) })
  const res = reply()
  await setFirstPassword({ auth: { sub: String(user._id), sid: 'revoked' }, body: { newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' } }, res)
  assert.equal(res.statusCode, 401)
  assert.equal((await User.findById(user._id).lean()).password_hash, user.password_hash)
  assert.equal(await Session.countDocuments({ user_id: user._id }), 0)
})

it('removes a phone even while a sign-in is writing the agent', async () => {
  const { bank, auth } = await makeBank()
  const hash = 'b'.repeat(64)
  const agent = await makeAgent({ bank_id: bank._id, device: { hash, name: 'Phone', at: new Date() } })
  const signIn = await mongoose.startSession()
  signIn.startTransaction()
  await Agent.updateOne({ _id: agent._id }, { $set: { 'device.used_at': new Date() } }, { session: signIn })
  setTimeout(() => signIn.commitTransaction(), 50)
  const res = reply()
  await setAgentDevice({ auth, params: { id: String(agent._id) }, body: { action: 'remove', code: deviceCode(hash) } }, res)
  await signIn.endSession()
  assert.equal(res.statusCode, 200, JSON.stringify(res.body))
  assert.equal((await Agent.findById(agent._id).lean()).device?.hash, undefined)
})

it('keeps the handed-over date when confirms for two days arrive together', async () => {
  const agent = await makeAgent({})
  for (const day of ['2026-02-01', '2026-02-02']) {
    await Transaction.collection.insertOne({
      agent_id: agent._id, customer_id: id(), transact_type: 'D', transact_mode: 'C', receipt_no: day,
      transact_amt: mongoose.Types.Decimal128.fromString('50'), transaction_status: 'A', handover_status: 'pending',
      collect_date: new Date(`${day}T06:00:00Z`), created_at: new Date(`${day}T06:00:00Z`),
    })
  }
  await Promise.all(['2026-02-01', '2026-02-02', '2026-02-01'].map((day) =>
    confirmHandover({ auth: { sub: String(agent.user_id) }, body: { fromDate: day, toDate: day } }, reply())))
  assert.equal((await Agent.findById(agent._id).lean()).last_handover_date.toISOString(), '2026-02-02T18:29:59.999Z')
})

it('approves only the profile version the bank was shown', async () => {
  const { bank, auth } = await makeBank()
  const user = await User.create({ userID: 'editor', name: 'Old Name', email: 'editor@example.com', role: 'Agent', password_hash: 'x' })
  const requested = new Date()
  const agent = await makeAgent({ user_id: user._id, bank_id: bank._id, pending_update: { name: 'Swapped', requested_at: requested } })
  const approve = async (at) => {
    const res = reply()
    await approveAgentUpdate({ auth, params: { id: String(agent._id) }, body: { requestedAt: at.toISOString() } }, res)
    return res.statusCode
  }
  assert.equal(await approve(new Date(requested - 1000)), 409)
  assert.equal((await User.findById(user._id).lean()).name, 'Old Name')
  assert.equal(await approve(requested), 200)
  assert.equal((await User.findById(user._id).lean()).name, 'Swapped')
})

it('stops at 200 refused-offline warnings when they arrive together', async () => {
  const agent = await makeAgent({})
  const row = { bank_id: agent.bank_id, collection_name: 'transactions', document_id: agent._id, description: 'd', changed_field: 'offline_refused', updated_by: agent.user_id }
  await AuditLog.create(Array.from({ length: 199 }, (_, i) => ({ ...row, new_value: { client_tx_id: `old${i}` } })))
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  for (let i = 0; i < 10; i += 1) {
    const res = Object.assign(new EventEmitter(), { statusCode: 400, json() {} })
    recordRefusedOffline({ auth: { sub: agent.user_id }, body: { clientTxId: `p${i}`, customerId: String(id()), transactTime: 't', amount: 1 } }, res, () => {})
    res.emit('finish')
  }
  await new Promise((resolve) => setTimeout(resolve, 2000))
  assert.equal(await AuditLog.countDocuments({ bank_id: agent.bank_id, changed_field: 'offline_refused' }), 200)
}, 20000)

it('keeps the rejected values in the audit row', async () => {
  const { bank, auth } = await makeBank()
  const agent = await makeAgent({ bank_id: bank._id, pending_update: { name: 'Refused Name', requested_at: new Date() } })
  const res = reply()
  await rejectAgentUpdate({ auth, params: { id: String(agent._id) }, body: {} }, res)
  assert.equal(res.statusCode, 200)
  const row = await AuditLog.findOne({ document_id: agent._id, changed_field: 'pending_update' }).lean()
  assert.equal(row.previous_value?.name, 'Refused Name')
})
