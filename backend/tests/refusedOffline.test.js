import { jest, describe, it, expect, afterEach } from '@jest/globals'
import { EventEmitter } from 'node:events'
import mongoose from 'mongoose'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { recordRefusedOffline } from '../utils/refusedOffline.js'
import { chain } from './helpers.js'

const post = async (body, status) => {
  const res = Object.assign(new EventEmitter(), { statusCode: status, json() {} })
  recordRefusedOffline({ auth: { sub: new mongoose.Types.ObjectId() }, body }, res, () => {})
  res.json({ message: 'Customer is deactivated.' })
  res.emit('finish')
  await new Promise((resolve) => setTimeout(resolve, 20))
}

describe('refused offline collections', () => {
  afterEach(() => jest.restoreAllMocks())

  it('tells the bank about a queued entry that is refused, and only then', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: new mongoose.Types.ObjectId(), bank_id: new mongoose.Types.ObjectId() }))
    jest.spyOn(Customer, 'findOne').mockImplementation(() => chain({ name: 'Ravi', account_no: '7' }))
    jest.spyOn(AuditLog, 'exists').mockResolvedValue(null)
    const create = jest.spyOn(AuditLog, 'create').mockResolvedValue({})
    const queued = { clientTxId: 'c1', customerId: String(new mongoose.Types.ObjectId()), amount: 200, transactTime: '2026-12-30T10:00:00Z' }

    await post(queued, 503)
    await post(queued, 401)
    await post(queued, 201)
    await post({ ...queued, transactTime: undefined }, 400)
    expect(create).not.toHaveBeenCalled()

    await post(queued, 400)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][0].description).toMatch(/deposit of ₹200 for "Ravi".*Customer is deactivated\./)
  })
})
