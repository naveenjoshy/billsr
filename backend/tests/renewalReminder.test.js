import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { createMockRes } from './helpers.js'
import { extendLicense, sendRenewalReminder } from '../controllers/admin.banks.controller.js'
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
