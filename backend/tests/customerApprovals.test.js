import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import {
  approveCustomerEnrollment,
  approveCustomerUpdate,
  rejectCustomerEnrollment,
  rejectCustomerUpdate,
} from '../controllers/bank.customer.approvals.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { TxLock } from '../models/TxLock.js'
import { stubDistributedTxLock, stubTransactionSession, restoreDistributedTxLock } from './distributedLockStub.js'
import { createMockRes, chain } from './helpers.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))


const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

describe('approving a customer update', () => {
  beforeEach(() => {
    Object.defineProperty(mongoose.connection, 'readyState', { get: () => 1, configurable: true })
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => ({}))
    jest.spyOn(TxLock, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({}))
    stubTransactionSession()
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

describe('approval, rejection and busy-lock paths', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())

  // Stored record. Each findOne returns its own copy, as a database does.
  function storeCustomer(fields, bankId) {
    const stored = {
      _id: new mongoose.Types.ObjectId(),
      bank_id: bankId,
      name: 'Old Name',
      agent_id: new mongoose.Types.ObjectId(),
      audit_trail: {},
      ...fields,
    }
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => {
      const copy = { ...stored, audit_trail: { ...stored.audit_trail } }
      copy.save = async function save() {
        const next = { ...this }
        delete next.save
        Object.assign(stored, next)
      }
      return copy
    })
    return stored
  }

  function stubBank(userId) {
    const bankId = new mongoose.Types.ObjectId()
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: bankId, user_id: userId }))
    return bankId
  }

  it('approving an update applies the pending change, clears it and writes one audit entry', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = stubBank(userId)
    const audit = jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
    const stored = storeCustomer({ pending_update: { name: 'New Name' } }, bankId)

    const res = createMockRes()
    await approveCustomerUpdate({ auth: { sub: userId }, params: { id: String(stored._id) } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(stored.name, 'New Name')
    assert.equal(stored.pending_update, null)
    assert.equal(stored.approval_status, 'APPROVED')
    assert.equal(audit.mock.calls.length, 1)
    assert.equal(audit.mock.calls[0][0][0].changed_field, 'pending_update')
  })

  it('rejecting an update clears the pending change and leaves the customer as it was', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = stubBank(userId)
    const audit = jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
    const pending = { name: 'Rejected Name' }
    const stored = storeCustomer({ pending_update: pending }, bankId)

    const res = createMockRes()
    await rejectCustomerUpdate({ auth: { sub: userId }, params: { id: String(stored._id) }, body: { reason: 'Mismatch' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(stored.name, 'Old Name')
    assert.equal(stored.pending_update, null)
    assert.equal(audit.mock.calls[0][0][0].previous_value.name, 'Rejected Name')
  })

  it('refuses to reject an update when none is waiting, and records nothing', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = stubBank(userId)
    const audit = jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
    const stored = storeCustomer({ pending_update: null }, bankId)

    const res = createMockRes()
    await rejectCustomerUpdate({ auth: { sub: userId }, params: { id: String(stored._id) } }, res)

    assert.equal(res.statusCode, 400)
    assert.equal(audit.mock.calls.length, 0)
  })

  it('rejecting an enrollment marks the customer rejected and keeps the given reason', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = stubBank(userId)
    jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
    const stored = storeCustomer({ status: 'P', is_approved: false }, bankId)

    const res = createMockRes()
    await rejectCustomerEnrollment({ auth: { sub: userId }, params: { id: String(stored._id) }, body: { reason: 'Missing KYC' } }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(stored.status, 'R')
    assert.equal(stored.approval_status, 'REJECTED')
    assert.equal(stored.rejection_reason, 'Missing KYC')
  })

  it('refuses to reject an enrollment that is already active, and leaves it active', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = stubBank(userId)
    const audit = jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
    const stored = storeCustomer({ status: 'A', is_approved: true }, bankId)

    const res = createMockRes()
    await rejectCustomerEnrollment({ auth: { sub: userId }, params: { id: String(stored._id) }, body: { reason: 'Stale screen' } }, res)

    assert.equal(res.statusCode, 409)
    assert.equal(stored.status, 'A')
    assert.equal(audit.mock.calls.length, 0)
  })

  it('refuses to approve a rejected enrollment, and a reject records the pending status it came from', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = stubBank(userId)
    jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
    const rejected = storeCustomer({ status: 'R', is_approved: false }, bankId)

    const approveRes = createMockRes()
    await approveCustomerEnrollment({ auth: { sub: userId }, params: { id: String(rejected._id) } }, approveRes)
    assert.equal(approveRes.statusCode, 409)
    assert.equal(rejected.status, 'R')

    const pending = storeCustomer({ status: 'P', is_approved: false }, bankId)
    const audit = AuditLog.create.mock.calls
    const rejectRes = createMockRes()
    await rejectCustomerEnrollment({ auth: { sub: userId }, params: { id: String(pending._id) }, body: { reason: 'Missing KYC' } }, rejectRes)
    assert.equal(rejectRes.statusCode, 200)
    assert.equal(audit[audit.length - 1][0][0].previous_value, 'P')
  })

  it('answers 503 and changes nothing when the customer lock stays busy', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = stubBank(userId)
    jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => doc)
    const stored = storeCustomer({ pending_update: { name: 'New Name' } }, bankId)
    // Another process holds the lock: every attempt hits a duplicate key.
    jest.spyOn(TxLock, 'findOneAndUpdate').mockRejectedValue(Object.assign(new Error('duplicate key'), { code: 11000 }))
    // First clock read sets the deadline; the next read is past it, so the wait ends at once.
    let clock = 0
    jest.spyOn(Date, 'now').mockImplementation(() => (clock += 60_000))

    const res = createMockRes()
    await approveCustomerUpdate({ auth: { sub: userId }, params: { id: String(stored._id) } }, res)

    assert.equal(res.statusCode, 503)
    assert.match(res.body.message, /Please try again/)
    assert.equal(stored.name, 'Old Name')
    assert.deepEqual(stored.pending_update, { name: 'New Name' })
  })
})
