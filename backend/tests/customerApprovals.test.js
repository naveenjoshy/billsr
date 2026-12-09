import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { approveCustomerUpdate } from '../controllers/bank.customer.approvals.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { TxLock } from '../models/TxLock.js'

const chain = (value) => ({ select() { return this }, lean: async () => value })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
  }
}

const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

describe('approving a customer update', () => {
  beforeEach(() => {
    Object.defineProperty(mongoose.connection, 'readyState', { get: () => 1, configurable: true })
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => ({}))
    jest.spyOn(TxLock, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({}))
    jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
      withTransaction: async (fn) => fn(),
      endSession: async () => {},
    }))
  })

  afterEach(() => {
    jest.restoreAllMocks()
    if (originalReadyState) Object.defineProperty(mongoose.connection, 'readyState', originalReadyState)
  })

  it('lets only one of two simultaneous approvals apply the same update', async () => {
    const bankId = new mongoose.Types.ObjectId()
    const userId = new mongoose.Types.ObjectId().toString()
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: bankId, user_id: userId }))
    const audit = jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)

    // Stored record. Each findOne returns its own copy, as a database does, so two
    // requests can both read the pending update before either one saves.
    const stored = {
      _id: new mongoose.Types.ObjectId(),
      bank_id: bankId,
      name: 'Old Name',
      shop_name: 'Shop',
      agent_id: new mongoose.Types.ObjectId(),
      audit_trail: {},
      pending_update: { name: 'New Name' },
    }
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => {
      const copy = { ...stored, audit_trail: { ...stored.audit_trail } }
      copy.save = async function save() {
        await sleep(5)
        const fields = { ...this }
        delete fields.save
        Object.assign(stored, fields)
      }
      return copy
    })

    const first = createMockRes()
    const second = createMockRes()
    const params = { id: String(stored._id) }
    await Promise.all([
      approveCustomerUpdate({ auth: { sub: userId }, params }, first),
      approveCustomerUpdate({ auth: { sub: userId }, params }, second),
    ])

    assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 400])
    assert.equal(audit.mock.calls.length, 1)
    assert.equal(stored.name, 'New Name')
  })
})
