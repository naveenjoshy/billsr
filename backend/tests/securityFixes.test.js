import { jest, describe, it, beforeAll, afterAll, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import '../models/Agent.js'
import '../models/Scheme.js'
import { createAgentTransaction } from '../controllers/agent.transactions.controller.js'
import { refreshToken } from '../controllers/auth.controller.js'
import { onboardCustomer, updateAgentCustomer } from '../controllers/agent.customers.controller.js'
import { updateBankCustomer } from '../controllers/bank.customer.edits.controller.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Session } from '../models/Session.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { isValidEmail, OTP_PURPOSES } from '../utils/otp.js'
import { isPhotoUsedByAnother } from '../utils/photoOwnership.js'
import { createMockRes } from './helpers.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

const oid = () => new mongoose.Types.ObjectId()

describe('email rules', () => {
  it('refuses very long and look-alike addresses, and staff cannot create reset codes', () => {
    assert.equal(isValidEmail('asha@example.com'), true)
    assert.equal(isValidEmail(`a@${'.'.repeat(100000)}@`), false)
    assert.equal(isValidEmail('asha@exa\u00admple.com'), false)
    assert.equal(isValidEmail('asha@\uff45xample.com'), false)
    assert.equal(OTP_PURPOSES.includes('password_reset'), false)
  })
})

describe('audit fixes against a real database', () => {
  let replSet
  beforeAll(async () => {
    process.env.JWT_SECRET ??= 'test-jwt-secret'
    replSet = await startReplSet()
    await Promise.all([Session.init(), Customer.init()])
  }, 120000)
  afterAll(() => stopReplSet(replSet))
  afterEach(() => jest.restoreAllMocks())

  it('keeps a photo key with the one customer that owns it', async () => {
    const owner = await Customer.create({ agent_id: oid(), bank_id: oid(), account_no: 'P1', name: 'X', phone: '1', customer_photo_url: 'customer_photo/x.jpg' })
    assert.equal(await isPhotoUsedByAnother(['customer_photo/x.jpg']), true)
    assert.equal(await isPhotoUsedByAnother(['customer_photo/x.jpg'], oid()), true)
    assert.equal(await isPhotoUsedByAnother(['customer_photo/x.jpg'], owner._id), false)
    assert.equal(await isPhotoUsedByAnother(['customer_photo/new.jpg', null]), false)
  })

  it('refuses another customer\'s photo on every screen that saves one, and keeps old addresses editable', async () => {
    const { agent, customer } = await collector()
    const bankUser = oid()
    await mongoose.connection.collection('banks').insertOne({ _id: agent.bank_id, user_id: bankUser, license_expiry: new Date(Date.now() + 86400e3) })
    const taken = `customer_photo/${'1'.repeat(36)}.jpg`
    await Customer.create({ agent_id: oid(), bank_id: oid(), account_no: 'PX', name: 'Other', phone: '1', customer_photo_url: taken })
    await Customer.collection.updateOne({ _id: customer._id }, { $set: { email: 'jos\u00e9@example.com' } })

    const call = async (handler, userId, body) => {
      const res = createMockRes()
      await handler({ auth: { sub: String(userId) }, params: { id: String(customer._id) }, body }, res)
      return res
    }
    const onboarding = { name: 'New', phone: '9000000000', shopName: 'S', address: 'A', category: 'Retail', customerPhotoUrl: taken }
    for (const [handler, userId, body] of [
      [onboardCustomer, agent.user_id, onboarding],
      [updateAgentCustomer, agent.user_id, { customerPhotoUrl: taken }],
      [updateBankCustomer, bankUser, { customerPhotoUrl: taken }],
    ]) {
      const res = await call(handler, userId, body)
      assert.equal(res.statusCode, 400)
      assert.match(res.body.message, /belongs to another customer/)
    }

    for (const [handler, userId] of [[updateBankCustomer, bankUser], [updateAgentCustomer, agent.user_id]]) {
      const edit = await call(handler, userId, { name: 'Renamed', email: 'jos\u00e9@example.com' })
      assert.equal(edit.statusCode, 200, edit.body?.message)
    }
  })

  async function collector({ schemeStatus = 'A' } = {}) {
    const [userId, bankId, schemeId] = [oid(), oid(), oid()]
    const agent = { _id: oid(), user_id: userId, bank_id: bankId, receipt_code: 'A1' }
    await mongoose.connection.collection('agents').insertOne(agent)
    await mongoose.connection.collection('schemes').insertOne({ _id: schemeId, bank_id: bankId, scheme_name: 'S', status: schemeStatus })
    const customer = await Customer.create({ agent_id: agent._id, bank_id: bankId, account_no: `T${schemeId}`, name: 'C', phone: '1', status: 'A' })
    await CustomerScheme.create({ customer_id: customer._id, scheme_id: schemeId, scheme_opening_amount: 0, remittance_periodicity: 'D' })
    return { agent, customer, schemeId }
  }
  const post = async (agent, body) => {
    const res = createMockRes()
    await createAgentTransaction({ auth: { sub: String(agent.user_id) }, body }, res)
    return res
  }

  it('does not post to a suspended scheme when the scheme is left out', async () => {
    const { agent, customer } = await collector({ schemeStatus: 'S' })
    const res = await post(agent, { customerId: String(customer._id), amount: 10 })
    assert.equal(res.statusCode, 400)
    assert.equal(await Transaction.countDocuments({ customer_id: customer._id }), 0)
  })

  it('refuses a withdrawal from the former agent of a moved customer', async () => {
    const { agent, customer } = await collector()
    await Customer.collection.updateOne(
      { _id: customer._id },
      { $set: { agent_id: oid(), previous_agents: [{ agent_id: agent._id, moved_at: new Date() }] } },
    )
    const res = await post(agent, { customerId: String(customer._id), amount: 10, type: 'W', transactTime: new Date(Date.now() - 60000).toISOString() })
    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /moved to another agent/)
  })

  it('takes the same balance lock however the id is capitalised', async () => {
    const { agent, customer, schemeId } = await collector()
    const lock = jest.spyOn(mongoose.connection.collection('txlocks'), 'findOneAndUpdate')
    const res = await post(agent, { customerId: String(customer._id).toUpperCase(), amount: 10 })
    assert.equal(res.statusCode, 201)
    const keys = lock.mock.calls.map(([filter]) => filter._id)
    assert.ok(keys.includes(`${customer._id}_${schemeId}`), keys.join())
  })

  async function renewal() {
    const user = await User.collection.insertOne({ _id: oid(), role: 'SuperAdmin', is_active: true, userID: `u${Date.now()}`, name: 'N', email: `${Date.now()}@x.test`, password_hash: await bcrypt.hash('x', 4) })
    const userId = user.insertedId
    await Session.create({ session_id: `sid-${userId}`, user_id: userId, expires_at: new Date(Date.now() + 60000) })
    const token = jwt.sign({ sub: String(userId), sid: `sid-${userId}` }, `${process.env.JWT_SECRET}_refresh`)
    const res = createMockRes()
    res.cookie = () => res
    res.clearCookie = () => res
    return { userId, res, token, run: () => refreshToken({ cookies: { refreshToken: token } }, res) }
  }

  it('lets many tabs renew the same login at once', async () => {
    const tabs = await renewal()
    const codes = await Promise.all(Array.from({ length: 10 }, async () => {
      const res = createMockRes()
      res.cookie = () => res
      await refreshToken({ cookies: { refreshToken: tabs.token } }, res)
      return res.statusCode
    }))
    assert.deepEqual(codes, Array(10).fill(200))
  })

  it('renews a session, and not one revoked while the renewal is in flight', async () => {
    const ok = await renewal()
    await ok.run()
    assert.equal(ok.res.statusCode, 200)
    assert.equal(await Session.countDocuments({ user_id: ok.userId }), 2)

    const revoked = await renewal()
    const findUser = User.findById.bind(User)
    jest.spyOn(User, 'findById').mockImplementation((id) => ({
      select: async (fields) => {
        await Session.deleteMany({ user_id: id })
        return findUser(id).select(fields)
      },
    }))
    await revoked.run()
    assert.equal(revoked.res.statusCode, 401)
    assert.equal(await Session.countDocuments({ user_id: revoked.userId }), 0)
  })
})
