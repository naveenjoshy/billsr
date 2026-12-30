import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import crypto from 'node:crypto'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { User } from '../models/User.js'
import { login, refreshToken } from '../controllers/auth.controller.js'
import { createAgentTransaction } from '../controllers/agent.transactions.controller.js'
import { setSuspension } from '../controllers/admin.banks.controller.js'
import { verifyTokenAndSession } from '../middleware/auth.js'
import { blockedUserIds } from '../utils/bankAccess.js'
import { createMockRes } from './helpers.js'

process.env.JWT_SECRET ??= 'test-jwt-secret'

let replSet
beforeAll(async () => { replSet = await startReplSet() }, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => jest.restoreAllMocks())

const PASSWORD = 'ValidPass@1'
const PHONE = 'a'.repeat(64)
const signIn = async (userID, ip, password = PASSWORD) => {
  const res = createMockRes()
  await login({ ip, cookies: {}, headers: { 'x-device-id': PHONE }, body: { username: userID, password } }, res)
  return res
}
const makeUser = async (userID, role) => User.create({
  userID, role, name: userID, email: `${userID}@example.com`, first_login_at: new Date(),
  password_hash: await bcrypt.hash(PASSWORD, 4),
})

it('refuses login, requests, renewal and live connections once the bank is suspended', async () => {
  const bankUser = await makeUser('bankowner', 'Bank')
  const agentUser = await makeUser('bankagent', 'Agent')
  const bank = await Bank.create({ user_id: bankUser._id, bank_name: 'B', address: 'A', phone: '9000000000', license_expiry: new Date(Date.now() + 2 * 86400e3) })
  await Agent.collection.insertOne({ user_id: agentUser._id, bank_id: bank._id, device: { hash: crypto.createHash('sha256').update(PHONE).digest('hex') } })

  const sessions = []
  for (const user of [bankUser, agentUser]) {
    const res = await signIn(user.userID, '10.0.0.1')
    assert.equal(res.statusCode, 200)
    assert.equal((await verifyTokenAndSession(res.cookies.accessToken.val)).errorStatus, undefined)
    sessions.push(res.cookies)
  }
  const logins = [{ sub: String(bankUser._id), role: 'Bank' }, { sub: String(agentUser._id), role: 'Agent' }]
  assert.equal((await blockedUserIds(logins)).size, 0)

  await Bank.updateOne({ _id: bank._id }, { 'compliance_status.account_status': 'Suspended' })

  assert.equal((await blockedUserIds(logins)).size, 2)
  for (const [i, user] of [bankUser, agentUser].entries()) {
    assert.equal((await verifyTokenAndSession(sessions[i].accessToken.val)).errorStatus, 403)
    const renewal = createMockRes()
    await refreshToken({ cookies: { refreshToken: sessions[i].refreshToken.val } }, renewal)
    assert.equal(renewal.statusCode, 403)
    assert.equal((await signIn(user.userID, '10.0.0.1')).statusCode, 403)
  }
})

it('lets the owner sign in from a known address while strangers have the account locked', async () => {
  await makeUser('lockowner', 'Superadmin')
  assert.equal((await signIn('lockowner', '10.1.0.1')).statusCode, 200)
  for (let i = 0; i < 20; i += 1) await signIn('lockowner', `10.2.0.${i}`, 'wrong')

  assert.equal((await signIn('lockowner', '10.3.0.1')).statusCode, 429)
  assert.equal((await signIn('lockowner', '10.1.0.1')).statusCode, 200)
})

it('accepts collections queued around a block only after it lifts, and only that old', async () => {
  const day = 86400e3
  const bank = await Bank.create({ user_id: new mongoose.Types.ObjectId(), bank_name: 'C', address: 'A', phone: '9000000001', license_expiry: new Date(Date.now() + 90 * day) })
  const agentUser = new mongoose.Types.ObjectId()
  await Agent.collection.insertOne({ user_id: agentUser, bank_id: bank._id })
  // The customer does not exist, so an accepted time gets as far as "not found".
  const post = async (daysAgo) => {
    const res = createMockRes()
    const body = { customerId: String(new mongoose.Types.ObjectId()), amount: 100, transactTime: new Date(Date.now() - daysAgo * day).toISOString() }
    await createAgentTransaction({ auth: { sub: String(agentUser) }, body }, res)
    return res.statusCode
  }
  const toggle = async (suspend) => {
    const res = createMockRes()
    await setSuspension({ auth: { sub: String(new mongoose.Types.ObjectId()) }, params: { id: String(bank._id) }, body: { suspend, justification: 'test' } }, res)
    assert.equal(res.statusCode, 200)
  }

  assert.equal(await post(8), 400)
  await toggle(true)
  // As if the suspension had lasted ten days.
  await Bank.updateOne({ _id: bank._id }, { 'compliance_status.suspended_at': new Date(Date.now() - 10 * day) })
  await toggle(false)

  assert.equal(await post(10), 404)
  assert.equal(await post(16.5), 404)
  assert.equal(await post(18), 400)

  await Bank.updateOne({ _id: bank._id }, { 'compliance_status.block_until': new Date(Date.now() - 8 * day) })
  assert.equal(await post(8), 400)
})
