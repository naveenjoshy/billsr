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


describe('setAgentRouteCustomers', () => {
  beforeEach(() => stubTransactionSession())
  afterEach(() => jest.restoreAllMocks())

  const agentId = new mongoose.Types.ObjectId()
  const routeId = new mongoose.Types.ObjectId()
  const req = (customerIds) => ({
    auth: { sub: 'user-1' },
    params: { id: String(routeId) },
    body: { customerIds },
  })

  const mockRoute = () => ({ _id: routeId, customer_ids: [], save: async function save() { return this } })

  it('rejects customers that are not assigned to the agent and saves nothing', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(() => ({ lean: async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }) }))
    const route = mockRoute()
    jest.spyOn(Route, 'findOne').mockImplementation(() => Object.assign(Promise.resolve(route), { session: async () => route }))
    jest.spyOn(Customer, 'countDocuments').mockImplementation(async () => 1) // only one of the two ids is this agent's
    const pull = jest.spyOn(Route, 'updateMany').mockImplementation(async () => ({}))

    const res = createMockRes()
    const ours = new mongoose.Types.ObjectId().toString()
    const theirs = new mongoose.Types.ObjectId().toString()
    await setAgentRouteCustomers(req([ours, theirs]), res)

    assert.equal(res.statusCode, 400)
    assert.deepEqual(route.customer_ids, [])
    assert.equal(pull.mock.calls.length, 0)
  })

  it('returns 404 for a route that belongs to another agent', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(() => ({ lean: async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }) }))
    jest.spyOn(Route, 'findOne').mockImplementation(async () => null)

    const res = createMockRes()
    await setAgentRouteCustomers(req([]), res)
    assert.equal(res.statusCode, 404)
  })

  it('saves the new order and pulls those customers out of other routes', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(() => ({ lean: async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }) }))
    const route = mockRoute()
    jest.spyOn(Route, 'findOne').mockImplementation(() => Object.assign(Promise.resolve(route), { session: async () => route }))
    jest.spyOn(Customer, 'countDocuments').mockImplementation(async () => 2)
    const pull = jest.spyOn(Route, 'updateMany').mockImplementation(async () => ({}))
    jest.spyOn(Route, 'find').mockImplementation(() => chain([]))
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))

    const a = new mongoose.Types.ObjectId().toString()
    const b = new mongoose.Types.ObjectId().toString()
    const res = createMockRes()
    await setAgentRouteCustomers(req([b, a, b]), res) // duplicate b is dropped

    assert.equal(res.statusCode, 200)
    assert.deepEqual(route.customer_ids.map(String), [b, a])
    assert.equal(pull.mock.calls.length, 1)
    assert.deepEqual(res.body.route.customerIds, [b, a])
  })
})
