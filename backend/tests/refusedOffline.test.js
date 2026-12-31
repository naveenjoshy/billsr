import { jest, describe, it, expect, afterEach } from '@jest/globals'
import { EventEmitter } from 'node:events'
import mongoose from 'mongoose'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { recordRefusedOffline } from '../utils/refusedOffline.js'
import { chain } from './helpers.js'
import { restoreDistributedTxLock, stubDistributedTxLock } from './distributedLockStub.js'

const post = async (body, status) => {
  const res = Object.assign(new EventEmitter(), { statusCode: status, json() {} })
  recordRefusedOffline({ auth: { sub: new mongoose.Types.ObjectId() }, body }, res, () => {})
  res.json({ message: 'Customer is deactivated.' })
  res.emit('finish')
  await new Promise((resolve) => setTimeout(resolve, 20))
}

describe('refused offline collections', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())

  it('tells the bank about a queued entry that is refused, and only then', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: new mongoose.Types.ObjectId(), bank_id: new mongoose.Types.ObjectId() }))
    jest.spyOn(Customer, 'findOne').mockImplementation(() => chain({ name: 'Ravi', account_no: '7' }))
    jest.spyOn(AuditLog, 'exists').mockResolvedValue(null)
    const create = jest.spyOn(AuditLog, 'create').mockResolvedValue({})
    const today = jest.spyOn(AuditLog, 'countDocuments').mockResolvedValue(0)
    const queued = { clientTxId: 'c1', customerId: String(new mongoose.Types.ObjectId()), amount: 200, transactTime: '2026-12-30T10:00:00Z' }

    await post(queued, 503)
    await post(queued, 401)
    await post(queued, 201)
    await post({ ...queued, transactTime: undefined }, 400)
    expect(create).not.toHaveBeenCalled()

    await post(queued, 400)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][0].description).toMatch(/deposit of ₹200 for "Ravi".*Customer is deactivated\./)

    // No junk ids, no other types, and no more once the agent has filled the day.
    await post({ ...queued, clientTxId: 'c2', customerId: 'x'.repeat(5000) }, 400)
    expect(create).toHaveBeenCalledTimes(1)
    await post({ ...queued, clientTxId: 'c3', type: 'y'.repeat(5000) }, 400)
    expect(create.mock.calls[1][0].new_value.type).toBe('D')
    today.mockResolvedValue(200)
    await post({ ...queued, clientTxId: 'c4' }, 400)
    expect(create).toHaveBeenCalledTimes(2)
  })
})
