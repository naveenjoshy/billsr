import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import cookieParser from 'cookie-parser'
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import customerRoutes from '../routes/customer.routes.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { CustomerLoginLimit } from '../models/CustomerLoginLimit.js'
import { licenseNotice } from '../utils/bankAccess.js'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { Transaction } from '../models/Transaction.js'
import { hashOtpCode } from '../utils/otp.js'
import { istReportRange } from '../utils/istDay.js'

process.env.JWT_SECRET ??= 'test-jwt-secret'
process.env.OTP_SECRET ??= 'test-otp-secret'

const app = express()
app.set('trust proxy', 1)
app.use(express.json(), cookieParser())
app.use('/api/customer', customerRoutes)

let replSet
beforeAll(async () => { replSet = await startReplSet() }, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => jest.restoreAllMocks())

const MINE = `customerCode=${'e'.repeat(32)}`
const id = () => new mongoose.Types.ObjectId()
const makeCustomer = (fields) => Customer.create({
  agent_id: id(), bank_id: id(), name: 'Meera', phone: '9000000000', status: 'A', ...fields,
})

it('signs a customer in by email code and shows only their own statement', async () => {
  const own = await makeCustomer({ account_no: 'A1', email: 'meera@example.com', email_verified: true })
  const other = await makeCustomer({ account_no: 'A2', email: 'other@example.com', email_verified: true })
  const unverified = await makeCustomer({ account_no: 'A3', email: 'meera@example.com', email_verified: false })
  await Transaction.collection.insertOne({
    customer_id: own._id, scheme_id: id(), bank_id: own.bank_id, agent_id: own.agent_id, receipt_no: 'R1',
    transact_amt: mongoose.Types.Decimal128.fromString('250'), transact_type: 'D', transact_mode: 'C',
    transaction_status: 'A', collect_date: new Date(),
  })
  await OtpChallenge.create({
    target: 'meera@example.com', purpose: 'customer_login', requester: 'e'.repeat(32),
    code_hash: hashOtpCode({ code: '123456', target: 'meera@example.com', purpose: 'customer_login' }),
    expires_at: new Date(Date.now() + 60000),
  })

  assert.equal((await request(app).get('/api/customer/me')).status, 401)
  const wrong = await request(app).post('/api/customer/otp/verify').set('Cookie', MINE).send({ email: 'meera@example.com', code: '000000' })
  assert.equal(wrong.status, 400)

  const login = await request(app).post('/api/customer/otp/verify').set('Cookie', MINE).send({ email: 'Meera@Example.com', code: '123456' })
  assert.equal(login.status, 200)
  const cookie = login.headers['set-cookie']
  // The code works once.
  assert.equal((await request(app).post('/api/customer/otp/verify').set('Cookie', MINE).send({ email: 'meera@example.com', code: '123456' })).status, 400)

  const me = await request(app).get('/api/customer/me').set('Cookie', cookie)
  assert.deepEqual(me.body.accounts.map((a) => a.accountNo), ['A1'])

  const statement = await request(app).get(`/api/customer/accounts/${own._id}/statement`).set('Cookie', cookie)
  assert.equal(statement.body.period.range, 'month')
  assert.equal(statement.body.summary.receipts.total, 250)
  for (const stranger of [other, unverified]) {
    const res = await request(app).get(`/api/customer/accounts/${stranger._id}/statement`).set('Cookie', cookie)
    assert.equal(res.status, 404)
  }
})

it('answers a code request the same for unknown emails, and stores a code only for customers', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  await makeCustomer({ account_no: 'B1', email: 'known@example.com', email_verified: true })
  const create = jest.spyOn(OtpChallenge, 'create')
  const known = await request(app).post('/api/customer/otp/send').send({ email: 'known@example.com' })
  const unknown = await request(app).post('/api/customer/otp/send').send({ email: 'nobody@example.com' })
  assert.deepEqual([known.status, known.body], [unknown.status, unknown.body])
  // The code is made after the reply.
  for (let i = 0; i < 100 && !create.mock.calls.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(create.mock.calls.length, 1)
})

it('stops accepting a code after five wrong guesses', async () => {
  const target = 'guess@example.com'
  await OtpChallenge.create({
    target, purpose: 'customer_login', requester: 'e'.repeat(32),
    code_hash: hashOtpCode({ code: '123456', target, purpose: 'customer_login' }),
    expires_at: new Date(Date.now() + 60000),
  })
  const verify = (code) => request(app).post('/api/customer/otp/verify').set('Cookie', MINE).send({ email: target, code })
  for (let i = 0; i < 5; i += 1) assert.equal((await verify('000000')).status, 400)
  assert.equal((await verify('123456')).status, 400)
})

it('sends one code and three new ones, waits between them, and a sign-in starts the count again', async () => {
  const email = 'retry@example.com'
  const send = () => request(app).post('/api/customer/otp/send').send({ email })
  // Two minutes ago: past the short wait, well inside the hour.
  const waitOut = () => CustomerLoginLimit.updateMany({}, { $set: { sent_at: new Date(Date.now() - 2 * 60000) } })
  assert.equal((await send()).status, 200)
  assert.match((await send()).body.message, /Please wait/)
  for (let i = 0; i < 3; i += 1) { await waitOut(); assert.equal((await send()).status, 200) }
  await waitOut()
  assert.match((await send()).body.message, /try again in 58 minutes/)
  await CustomerLoginLimit.updateMany({}, { $set: { sent_at: new Date(Date.now() - 61 * 60000) } })
  assert.equal((await send()).status, 200)

  await OtpChallenge.deleteMany({ target: email })
  await OtpChallenge.create({
    target: email, purpose: 'customer_login', requester: 'e'.repeat(32),
    code_hash: hashOtpCode({ code: '123456', target: email, purpose: 'customer_login' }),
    expires_at: new Date(Date.now() + 60000),
  })
  assert.equal((await request(app).post('/api/customer/otp/verify').set('Cookie', MINE).send({ email, code: '123456' })).status, 200)
  assert.equal((await send()).status, 200)
})

it('never blocks an email for the day just for asking often', async () => {
  const email = 'tapper@example.com'
  const send = () => request(app).post('/api/customer/otp/send').send({ email })
  assert.equal((await send()).status, 200)
  for (let i = 0; i < 60; i += 1) assert.match((await send()).body.message, /Please wait/)
  await CustomerLoginLimit.updateMany({}, { $set: { sent_at: new Date(Date.now() - 2 * 60000) } })
  assert.equal((await send()).status, 200)
})

it('does not count a code that could not be sent', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  const email = 'down@example.com'
  await makeCustomer({ account_no: 'D1', email, email_verified: true })
  jest.spyOn(OtpChallenge, 'create').mockRejectedValueOnce(new Error('mail down'))
  assert.equal((await request(app).post('/api/customer/otp/send').send({ email })).status, 200)
  let row
  for (let i = 0; i < 100; i += 1) {
    row = await CustomerLoginLimit.findOne({ _id: new RegExp(`^${email}`) }).lean()
    if (row?.codes === 0) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(row.codes, 0)
  // The time is kept, so the hourly reset still applies, and the next request is not made to wait.
  assert.ok(row.sent_at)
  assert.equal((await request(app).post('/api/customer/otp/send').send({ email })).status, 200)
})

it('allows five sign-ins a day for one email', async () => {
  const email = 'daily@example.com'
  const signIn = async () => {
    await OtpChallenge.create({
      target: email, purpose: 'customer_login', requester: 'e'.repeat(32),
      code_hash: hashOtpCode({ code: '123456', target: email, purpose: 'customer_login' }),
      expires_at: new Date(Date.now() + 60000),
    })
    return request(app).post('/api/customer/otp/verify').set('Cookie', MINE).send({ email, code: '123456' })
  }
  for (let i = 0; i < 5; i += 1) assert.equal((await signIn()).status, 200)
  const sixth = await signIn()
  assert.equal(sixth.status, 429)
  assert.equal(sixth.headers['set-cookie'], undefined)
  assert.equal((await request(app).post('/api/customer/otp/send').send({ email })).status, 429)
})

it('warns agents at sign-in only when the bank licence is within 15 days or past', async () => {
  const userId = id()
  const bankId = id()
  await mongoose.connection.collection('banks').insertOne({ _id: bankId, user_id: id() })
  await Agent.collection.insertOne({ user_id: userId, bank_id: bankId })
  const now = Date.parse('2027-01-10T12:00:00+05:30')
  const noticeFor = async (date) => {
    await mongoose.connection.collection('banks').updateOne({ _id: bankId }, { $set: { license_expiry: new Date(`${date}T00:00:00+05:30`) } })
    return licenseNotice(userId, now)
  }
  assert.equal(await noticeFor('2027-01-26'), null)
  assert.match(await noticeFor('2027-01-25'), /in 15 days, on 25\/01\/2027/)
  assert.match(await noticeFor('2027-01-10'), /expires today/)
  assert.match(await noticeFor('2027-01-09'), /expired on 09\/01\/2027/)
})


it('replies to a code request without waiting for the customer lookup', async () => {
  let release
  const held = new Promise((resolve) => { release = resolve })
  const query = { collation: () => query, populate: () => query, lean: () => held }
  jest.spyOn(Customer, 'find').mockReturnValue(query)
  const res = await request(app).post('/api/customer/otp/send').send({ email: 'slow@example.com' })
  assert.equal(res.status, 200)
  release([])
}, 10000)

it('runs the financial year from April to March in India', () => {
  const march = istReportRange('financialYear', null, null, new Date('2027-03-31T23:00:00+05:30'))
  const april = istReportRange('financialYear', null, null, new Date('2027-04-01T01:00:00+05:30'))
  assert.equal(march.rangeLabel, 'Financial Year 2026-27')
  assert.equal(april.start.toISOString(), new Date('2027-04-01T00:00:00+05:30').toISOString())
})

it('keeps a stranger from using up the owner\'s codes or guesses', async () => {
  const email = 'target@example.com'
  const send = (ip) => request(app).post('/api/customer/otp/send').set('X-Forwarded-For', ip).send({ email })
  for (let i = 0; i < 6; i += 1) {
    await send('203.0.113.9')
    await CustomerLoginLimit.updateMany({ _id: new RegExp(`^${email}`) }, { $set: { sent_at: new Date(Date.now() - 2 * 60000) } })
  }
  assert.equal((await send('203.0.113.9')).status, 429)
  assert.equal((await send('198.51.100.7')).status, 200)

  await OtpChallenge.create({
    target: email, purpose: 'customer_login', requester: 'e'.repeat(32),
    code_hash: hashOtpCode({ code: '123456', target: email, purpose: 'customer_login' }),
    expires_at: new Date(Date.now() + 60000),
  })
  // Its own addresses, so earlier tests have not used up the route's per-IP limit.
  const verify = (cookie, code) => request(app).post('/api/customer/otp/verify').set('X-Forwarded-For', '198.51.100.8').set('Cookie', cookie).send({ email, code })
  for (let i = 0; i < 8; i += 1) assert.equal((await verify('customerCode=stranger', '000000')).status, 400)
  assert.equal((await verify(MINE, '123456')).status, 200)
})
