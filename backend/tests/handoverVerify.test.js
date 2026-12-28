import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Handover } from '../models/Handover.js'
import { verifyHandover } from '../controllers/bank.dashboard.controller.js'
import { createMockRes } from './helpers.js'

let replSet
beforeAll(async () => {
  replSet = await startReplSet()
  await Promise.all([Bank.init(), Handover.init(), AuditLog.init()])
}, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => { jest.restoreAllMocks() })
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})))
})

describe('verifyHandover', () => {
  it('a second verify gets 409 and keeps the first verifier and comment', async () => {
    const bankUser = new mongoose.Types.ObjectId()
    const bank = await Bank.create({ bank_name: 'Verify Bank', user_id: bankUser, phone: '9000000003', address: 'Verify address', license_expiry: new Date('2030-01-01') })
    const handover = await Handover.create({ agent_id: new mongoose.Types.ObjectId(), bank_id: bank._id, from_date: new Date('2026-01-01'), to_date: new Date('2026-01-01'), confirmed_by: bankUser })
    const verify = async (comment) => {
      const res = createMockRes()
      await verifyHandover({ params: { id: String(handover._id) }, body: { comment }, auth: { sub: String(bankUser) } }, res)
      return res
    }

    assert.equal((await verify('Checked the cash')).statusCode, 200)
    assert.equal((await verify('Changed my mind')).statusCode, 409)

    const stored = await Handover.findById(handover._id).lean()
    assert.equal(stored.bank_comment, 'Checked the cash')
    assert.equal(await AuditLog.countDocuments({ collection_name: 'handovers', document_id: handover._id }), 1)
  })
})
