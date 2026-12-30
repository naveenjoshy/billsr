import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { getAgentHome } from '../controllers/agent.controller.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Route } from '../models/Route.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { createMockRes, chain } from './helpers.js'



describe('getAgentHome customer list', () => {
  afterEach(() => jest.restoreAllMocks())

  // Mocks every query the agent home page makes. The agent's own customers come from customersForAgent.
  function setupAgentHome(customersForAgent) {
    const agentId = new mongoose.Types.ObjectId()
    const bankId = new mongoose.Types.ObjectId()

    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: agentId, bank_id: bankId, user_id: 'u1' }))
    jest.spyOn(User, 'findById').mockImplementation(() => chain({ name: 'Agent', userID: 'AG1' }))
    jest.spyOn(Bank, 'findById').mockImplementation(() => chain({ bank_name: 'Bank' }))
    jest.spyOn(Transaction, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Transaction, 'findOne').mockImplementation(() => chain(null))
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Route, 'find').mockImplementation(() => chain([]))
    jest.spyOn(CustomerScheme, 'find').mockImplementation(() => ({ populate: () => chain([]) }))
    // The home query chains allowDiskUse on its aggregate; a promise that also has allowDiskUse covers both uses.
    jest.spyOn(Transaction, 'aggregate').mockImplementation(() => Object.assign(Promise.resolve([]), { allowDiskUse: async () => [] }))
    jest.spyOn(CustomerScheme, 'aggregate').mockResolvedValue([])
    jest.spyOn(Customer, 'aggregate').mockResolvedValue([])
    return {
      agentId,
      customerFind: jest.spyOn(Customer, 'find').mockImplementation((filter) =>
        chain(filter.$or ? [] : customersForAgent)),
    }
  }

  it('shows only customers already assigned to the agent and never claims unassigned ones', async () => {
    const { agentId, customerFind } = setupAgentHome([])
    // A bank customer nobody owns yet: the old code would claim it for this agent.
    const unassignedId = new mongoose.Types.ObjectId()
    customerFind.mockImplementation((filter) =>
      chain(filter.$or ? [{ _id: unassignedId, name: 'Free shop' }] : []))
    const customerUpdate = jest.spyOn(Customer, 'updateMany')
    const txUpdate = jest.spyOn(Transaction, 'updateMany')

    const res = createMockRes()
    await getAgentHome({ auth: { sub: 'u1' } }, res)

    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body.customers, [])
    assert.equal(res.body.queue.customers, 0)
    assert.equal(customerFind.mock.calls.length, 1)
    assert.deepEqual(customerFind.mock.calls[0][0], { agent_id: agentId })
    assert.equal(customerUpdate.mock.calls.length, 0)
    assert.equal(txUpdate.mock.calls.length, 0)
  })

  it('reports a legacy customer whose enrollment is not approved as pending, not Active', async () => {
    setupAgentHome([{ _id: new mongoose.Types.ObjectId(), name: 'Legacy Pending', shop_name: 'Shop', is_approved: false }])

    const res = createMockRes()
    await getAgentHome({ auth: { sub: 'u1' } }, res)

    assert.equal(res.statusCode, 200)
    const [c] = res.body.customers
    assert.equal(c.status, 'P')
    assert.equal(c.isApproved, false)
  })
})
