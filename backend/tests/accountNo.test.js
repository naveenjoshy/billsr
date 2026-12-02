import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { checkAccountNo } from '../utils/accountNo.js'
import { Customer } from '../models/Customer.js'

describe('checkAccountNo', () => {
  afterEach((t) => t.mock.restoreAll())

  it('rejects a bad format with 400 and does not query the database', async (t) => {
    const find = t.mock.method(Customer, 'findOne', () => ({ lean: async () => null }))
    const res = await checkAccountNo('AB CD!', { currentAccountNo: 'OLD', customerId: new mongoose.Types.ObjectId() })
    assert.equal(res.error.status, 400)
    assert.equal(find.mock.callCount(), 0)
  })

  it('rejects an account number used by another customer with 409', async (t) => {
    t.mock.method(Customer, 'findOne', () => ({ lean: async () => ({ _id: 'other' }) }))
    const res = await checkAccountNo('ACC-1', { currentAccountNo: 'OLD', customerId: new mongoose.Types.ObjectId() })
    assert.equal(res.error.status, 409)
  })

  it('accepts a free account number and returns it trimmed', async (t) => {
    t.mock.method(Customer, 'findOne', () => ({ lean: async () => null }))
    const res = await checkAccountNo('  ACC-2 ', { currentAccountNo: 'OLD', customerId: new mongoose.Types.ObjectId() })
    assert.equal(res.value, 'ACC-2')
  })
})
