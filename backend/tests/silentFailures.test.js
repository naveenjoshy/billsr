import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'

import { deleteScheme } from '../controllers/bank.schemes.controller.js'
import { setBankCustomerStatus } from '../controllers/bank.customer.edits.controller.js'
import { logout } from '../controllers/auth.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Session } from '../models/Session.js'
import { Transaction } from '../models/Transaction.js'
import { stubDistributedTxLock, restoreDistributedTxLock } from './distributedLockStub.js'
import { createMockRes } from './helpers.js'

const userId = new mongoose.Types.ObjectId().toString()
const bankId = new mongoose.Types.ObjectId()

function stubBank() {
  jest.spyOn(Bank, 'findOne').mockReturnValue({ lean: async () => ({ _id: bankId, user_id: userId }), then: (r, j) => Promise.resolve({ _id: bankId, user_id: userId }).then(r, j) })
}

// Tests for silent failures: a write or audit row that fails must make the request fail, never report success.
describe('failures are not silently ignored', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => {
    restoreDistributedTxLock()
    jest.restoreAllMocks()
  })

  it('deleting a scheme in use returns 409 and deletes nothing', async () => {
    stubBank()
    const schemeId = new mongoose.Types.ObjectId()
    jest.spyOn(Scheme, 'findOne').mockResolvedValue({ _id: schemeId, scheme_name: 'S1', toObject: () => ({}) })
    jest.spyOn(CustomerScheme, 'countDocuments').mockReturnValue({ session: async () => 1 })
    jest.spyOn(Transaction, 'countDocuments').mockReturnValue({ session: async () => 0 })
    const del = jest.spyOn(Scheme, 'deleteOne').mockResolvedValue({})

    const res = createMockRes()
    await deleteScheme({ auth: { sub: userId }, params: { id: schemeId.toString() } }, res)

    assert.equal(res.statusCode, 409)
    assert.equal(del.mock.calls.length, 0)
  })

  it('a failed audit row when deleting a scheme returns 500, not success', async () => {
    stubBank()
    const schemeId = new mongoose.Types.ObjectId()
    jest.spyOn(Scheme, 'findOne').mockResolvedValue({ _id: schemeId, scheme_name: 'S1', toObject: () => ({}) })
    jest.spyOn(CustomerScheme, 'countDocuments').mockReturnValue({ session: async () => 0 })
    jest.spyOn(Transaction, 'countDocuments').mockReturnValue({ session: async () => 0 })
    jest.spyOn(Scheme, 'deleteOne').mockResolvedValue({})
    jest.spyOn(AuditLog, 'create').mockRejectedValue(new Error('audit down'))

    const res = createMockRes()
    await deleteScheme({ auth: { sub: userId }, params: { id: schemeId.toString() } }, res)

    assert.equal(res.statusCode, 500)
  })

  it('a failed audit row when deactivating a customer returns 500 and saves inside the transaction', async () => {
    stubBank()
    const customerId = new mongoose.Types.ObjectId()
    const customer = { _id: customerId, name: 'A', shop_name: 'B', status: 'A', audit_trail: {}, save: jest.fn(async () => customer) }
    jest.spyOn(Customer, 'findOne').mockReturnValue({ session: async () => customer })
    jest.spyOn(AuditLog, 'create').mockRejectedValue(new Error('audit down'))

    const res = createMockRes()
    await setBankCustomerStatus({ auth: { sub: userId }, params: { id: customerId.toString() }, body: { status: 'I' } }, res)

    assert.equal(res.statusCode, 500)
    assert.equal(customer.save.mock.calls.length, 1)
    assert.ok(customer.save.mock.calls[0][0].session, 'save must receive the transaction session')
  })

  it('sign-out fails when the session cannot be removed, instead of clearing cookies silently', async () => {
    jest.spyOn(Session, 'deleteOne').mockRejectedValue(new Error('db down'))
    const res = createMockRes()
    await assert.rejects(logout({ auth: { sid: 'abc' }, cookies: {} }, res), /db down/)
    assert.equal(res.cleared.length, 0)
  })
})
