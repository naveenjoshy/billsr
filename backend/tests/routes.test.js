import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { setAgentRouteCustomers } from '../controllers/agent.controller.js'
import { Agent } from '../models/Agent.js'
import { Customer } from '../models/Customer.js'
import { Route } from '../models/Route.js'

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
  }
}

describe('setAgentRouteCustomers', () => {
  afterEach((t) => t.mock.restoreAll())

  const agentId = new mongoose.Types.ObjectId()
  const routeId = new mongoose.Types.ObjectId()
  const req = (customerIds) => ({
    auth: { sub: 'user-1' },
    params: { id: String(routeId) },
    body: { customerIds },
  })

  const mockRoute = () => ({ _id: routeId, customer_ids: [], save: async function save() { return this } })

  it('rejects customers that are not assigned to the agent and saves nothing', async (t) => {
    t.mock.method(Agent, 'findOne', () => ({ lean: async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }) }))
    const route = mockRoute()
    t.mock.method(Route, 'findOne', async () => route)
    t.mock.method(Customer, 'countDocuments', async () => 1) // only one of the two ids is this agent's
    const pull = t.mock.method(Route, 'updateMany', async () => ({}))

    const res = createMockRes()
    const ours = new mongoose.Types.ObjectId().toString()
    const theirs = new mongoose.Types.ObjectId().toString()
    await setAgentRouteCustomers(req([ours, theirs]), res)

    assert.equal(res.statusCode, 400)
    assert.deepEqual(route.customer_ids, [])
    assert.equal(pull.mock.callCount(), 0)
  })

  it('returns 404 for a route that belongs to another agent', async (t) => {
    t.mock.method(Agent, 'findOne', () => ({ lean: async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }) }))
    t.mock.method(Route, 'findOne', async () => null)

    const res = createMockRes()
    await setAgentRouteCustomers(req([]), res)
    assert.equal(res.statusCode, 404)
  })

  it('saves the new order and pulls those customers out of other routes', async (t) => {
    t.mock.method(Agent, 'findOne', () => ({ lean: async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId() }) }))
    const route = mockRoute()
    t.mock.method(Route, 'findOne', async () => route)
    t.mock.method(Customer, 'countDocuments', async () => 2)
    const pull = t.mock.method(Route, 'updateMany', async () => ({}))

    const a = new mongoose.Types.ObjectId().toString()
    const b = new mongoose.Types.ObjectId().toString()
    const res = createMockRes()
    await setAgentRouteCustomers(req([b, a, b]), res) // duplicate b is dropped

    assert.equal(res.statusCode, 200)
    assert.deepEqual(route.customer_ids.map(String), [b, a])
    assert.equal(pull.mock.callCount(), 1)
    assert.deepEqual(res.body.route.customerIds, [b, a])
  })
})
