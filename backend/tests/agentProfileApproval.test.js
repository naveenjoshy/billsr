import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { approveAgentUpdate } from '../controllers/bank.agent.updates.controller.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { User } from '../models/User.js'
import { stubTransactionSession } from './distributedLockStub.js'
import { chain, createMockRes } from './helpers.js'

describe('approving an agent profile update', () => {
  beforeEach(() => stubTransactionSession())
  afterEach(() => jest.restoreAllMocks())

  it('saves the user, the agent and the audit row in one session, with old and new values', async () => {
    const bankId = new mongoose.Types.ObjectId()
    const user = {
      _id: new mongoose.Types.ObjectId(),
      name: 'Old Name',
      email: 'old@example.com',
      userID: 'agent1',
      set() {},
      save: jest.fn(async () => {}),
    }
    const agent = {
      _id: new mongoose.Types.ObjectId(),
      bank_id: bankId,
      user_id: user._id,
      phone_no: '111',
      address: 'Old address',
      agent_id_type: '',
      agent_id_number: '',
      audit_trail: {},
      pending_update: {
        requested_at: new Date(),
        name: 'New Name',
        email: 'new@example.com',
        phone_no: '999',
        address: 'New address',
      },
      save: jest.fn(async () => {}),
    }
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: bankId }))
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => agent)
    jest.spyOn(User, 'findById').mockImplementation(async () => user)
    jest.spyOn(User, 'findOne').mockImplementation(() => chain(null))
    jest.spyOn(Agent, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    const audit = jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))

    const res = createMockRes()
    await approveAgentUpdate({ auth: { sub: 'bank-user' }, params: { id: String(agent._id) }, body: { requestedAt: agent.pending_update.requested_at.toISOString() } }, res)

    assert.equal(res.statusCode, 200)
    // Both documents are saved with the transaction session, not on their own.
    const session = user.save.mock.calls[0][0].session
    assert.ok(session, 'user save uses a session')
    assert.equal(agent.save.mock.calls[0][0].session, session)
    assert.equal(audit.mock.calls[0][1].session, session)

    const [row] = audit.mock.calls[0][0]
    assert.deepEqual(row.previous_value, {
      name: 'Old Name',
      email: 'old@example.com',
      phone_no: '111',
      address: 'Old address',
      agent_id_type: '',
      agent_id_number: '',
    })
    assert.equal(row.new_value.name, 'New Name')
    assert.equal(row.new_value.email, 'new@example.com')
    assert.equal(row.new_value.phone_no, '999')
    assert.equal(row.new_value.address, 'New address')
  })
})
