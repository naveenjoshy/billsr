import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'

import { createAgentTransaction } from '../controllers/agent.transactions.controller.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { createMockRes } from './helpers.js'


describe('createAgentTransaction approval guard', () => {
  afterEach(() => jest.restoreAllMocks())

  it('rejects a legacy customer with no status whose enrollment is not approved', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const customerId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({ _id: agentId }))
    // Old record: no status field, is_approved false. The bank screens treat this as pending.
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => ({ _id: customerId, name: 'Legacy Stores', is_approved: false }))

    const res = createMockRes()
    await createAgentTransaction(
      { auth: { sub: userId }, body: { customerId: customerId.toString(), amount: 100 } },
      res,
    )

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /pending bank approval/i)
  })

  it('says a deactivated customer is deactivated, even if it was never approved', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const customerId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({ _id: agentId }))
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => ({ _id: customerId, name: 'Old Stores', status: 'I', is_approved: false }))

    const res = createMockRes()
    await createAgentTransaction(
      { auth: { sub: userId }, body: { customerId: customerId.toString(), amount: 100 } },
      res,
    )

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /deactivated/i)
  })
})
