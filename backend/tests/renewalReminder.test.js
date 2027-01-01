import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { createMockRes } from './helpers.js'
import { extendLicense, sendDueReminders, sendRenewalReminder } from '../controllers/admin.banks.controller.js'
import { Bank } from '../models/Bank.js'
import { User } from '../models/User.js'

let replSet
const env = { ...process.env }
beforeAll(async () => { replSet = await startReplSet() }, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => { process.env = { ...env }; jest.restoreAllMocks() })

it('emails an expiring bank once a day and leaves it unsent when the mail fails', async () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  delete process.env.SMTP_USER
  const user = await User.create({ userID: 'BNK-1', name: 'Manager', email: 'bank@example.com', password_hash: 'x', role: 'Bank' })
  const bank = await Bank.create({
    user_id: user._id, bank_name: 'Demo Bank', address: 'A', phone: '1', license_expiry: new Date(Date.now() + 3 * 86400e3),
  })
  const send = async () => {
    const res = createMockRes()
    await sendRenewalReminder({ params: { id: String(bank._id) }, auth: { sub: String(new mongoose.Types.ObjectId()) } }, res)
    return res
  }
  const sentAt = async () => (await Bank.findById(bank._id).lean()).compliance_status.last_renewal_reminder_sent

  process.env.OTP_DEV_LOG = 'false'
  assert.equal((await send()).statusCode, 500)
  assert.equal(await sentAt(), undefined)

  process.env.NODE_ENV = 'development'
  process.env.OTP_DEV_LOG = 'true'
  const ok = await send()
  assert.equal(ok.body.bank.canRemind, false)
  assert.ok(await sentAt())
  assert.match(log.mock.calls[0][0], /bank@example\.com/)
  assert.equal((await send()).statusCode, 409)
  assert.equal(log.mock.calls.length, 1)

  // A picked date cannot shorten the license.
  const { license_expiry: current } = await Bank.findById(bank._id).lean()
  const earlier = createMockRes()
  await extendLicense({
    params: { id: String(bank._id) },
    auth: { sub: String(new mongoose.Types.ObjectId()) },
    body: { expiryDate: new Date(current.getTime() - 2 * 86400e3).toISOString().slice(0, 10), justification: 'Wrong pick' },
  }, earlier)
  assert.equal(earlier.statusCode, 400)

  // A new license term starts with no reminder recorded.
  const res = createMockRes()
  await extendLicense({
    params: { id: String(bank._id) },
    auth: { sub: String(new mongoose.Types.ObjectId()) },
    body: { days: 365, justification: 'Renewed' },
  }, res)
  assert.equal(res.body.bank.reminderSentAt, null)
  assert.equal(await sentAt(), undefined)
})

it('sends automatic reminders once at 15, 7 and 1 days, and retries a failed one', async () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  delete process.env.SMTP_USER
  await Bank.deleteMany({})
  const user = await User.create({ userID: 'BNK-2', name: 'Manager', email: 'auto@example.com', password_hash: 'x', role: 'Bank' })
  const day = 86400e3
  const expiry = Date.now() + 40 * day
  await Bank.create({ user_id: user._id, bank_name: 'Auto Bank', address: 'A', phone: '1', license_expiry: new Date(expiry) })
  const at = (daysBefore) => sendDueReminders(expiry - daysBefore * day)

  process.env.OTP_DEV_LOG = 'false'
  assert.equal(await at(14), 0)
  process.env.NODE_ENV = 'development'
  process.env.OTP_DEV_LOG = 'true'
  assert.equal(await at(20), 0)
  for (const [daysBefore, expected] of [[14, 1], [13, 0], [8, 0], [6, 1], [5, 0], [0.5, 1], [0.4, 0]]) {
    assert.equal(await at(daysBefore), expected, `${daysBefore} days before`)
  }
  assert.equal(log.mock.calls.length, 3)
})
