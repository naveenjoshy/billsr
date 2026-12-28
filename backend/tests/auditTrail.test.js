import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { setAgentRouteCustomers } from '../controllers/agent.route.controller.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { Route } from '../models/Route.js'
import { chain, createMockRes } from './helpers.js'
import { stubTransactionSession } from './distributedLockStub.js'

describe('route customer changes are audited with previous and new values', () => {
  beforeEach(() => stubTransactionSession())
  afterEach(() => jest.restoreAllMocks())

  it('records the old and new customer lists in the audit row', async () => {
    const agentId = new mongoose.Types.ObjectId()
    const routeId = new mongoose.Types.ObjectId()
    const oldA = new mongoose.Types.ObjectId()
    const newB = new mongoose.Types.ObjectId()
    const route = { _id: routeId, name: 'North', customer_ids: [oldA], save: async function save() { return this } }

    jest.spyOn(Agent, 'findOne').mockImplementation(() => ({ lean: async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }) }))
    jest.spyOn(Route, 'findOne').mockImplementation(() => Object.assign(Promise.resolve(route), { session: async () => route }))
    jest.spyOn(Customer, 'countDocuments').mockImplementation(async () => 1)
    jest.spyOn(Route, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Route, 'updateMany').mockImplementation(async () => ({}))
    const audit = jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))

    const req = { auth: { sub: 'user-1' }, params: { id: String(routeId) }, body: { customerIds: [String(newB)] } }
    await setAgentRouteCustomers(req, createMockRes())

    assert.equal(audit.mock.calls.length, 1)
    const row = audit.mock.calls[0][0][0]
    assert.deepEqual(row.previous_value.customer_ids, [String(oldA)])
    assert.deepEqual(row.new_value.customer_ids, [String(newB)])
  })
})
