import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import mongoose from 'mongoose'

import { createAgentTransaction } from '../controllers/agent.controller.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
  }
}

describe('createAgentTransaction approval guard', () => {
  afterEach((t) => t.mock.restoreAll())

  it('rejects a legacy customer with no status whose enrollment is not approved', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const customerId = new mongoose.Types.ObjectId()
    t.mock.method(Agent, 'findOne', async () => ({ _id: agentId }))
    // Old record: no status field, is_approved false. The bank screens treat this as pending.
    t.mock.method(Customer, 'findOne', async () => ({ _id: customerId, name: 'Legacy Stores', is_approved: false }))

    const res = createMockRes()
    await createAgentTransaction(
      { auth: { sub: userId }, body: { customerId: customerId.toString(), amount: 100 } },
      res,
    )

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /pending bank approval/i)
  })
})
