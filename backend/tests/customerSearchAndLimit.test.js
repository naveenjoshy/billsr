import { jest, describe, it, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { listBankCustomers } from '../controllers/bank.customer.directory.controller.js'
import { updateAgentLimit } from '../controllers/bank.agents.controller.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { createMockRes, chain } from './helpers.js'

const bankId = new mongoose.Types.ObjectId()
const req = (extra) => ({ auth: { sub: String(new mongoose.Types.ObjectId()) }, ...extra })

afterEach(() => jest.restoreAllMocks())

describe('bank customer search', () => {
  it('matches the account number', async () => {
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: bankId }))
    jest.spyOn(Customer, 'aggregate').mockResolvedValue([])
    const count = jest.spyOn(Customer, 'countDocuments').mockResolvedValue(0)
    jest.spyOn(Customer, 'populate').mockResolvedValue([])
    jest.spyOn(CustomerScheme, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Agent, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Scheme, 'find').mockImplementation(() => chain([]))

    const res = createMockRes()
    await listBankCustomers(req({ query: { search: 'AC-42' } }), res)

    assert.equal(res.statusCode, 200)
    const [{ $or }] = count.mock.calls[0][0].$and
    assert.ok($or.some((c) => c.account_no?.test('AC-42')))
  })
})

describe('agent cash limit', () => {
  it('refuses a negative limit without saving', async () => {
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: bankId }))
    const find = jest.spyOn(Agent, 'findOne')
    const res = createMockRes()

    await updateAgentLimit(req({ params: { id: String(bankId) }, body: { limit: -5000, holdingDays: 1 } }), res)

    assert.equal(res.statusCode, 400)
    assert.equal(find.mock.calls.length, 0)
  })
})
