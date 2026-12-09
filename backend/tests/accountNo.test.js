import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { checkAccountNo, sendIfDuplicateAccount } from '../utils/accountNo.js'
import { Customer } from '../models/Customer.js'

function fakeRes() {
  const res = { statusCode: null, body: null }
  res.status = (code) => ((res.statusCode = code), res)
  res.json = (body) => ((res.body = body), res)
  return res
}

describe('checkAccountNo', () => {
  afterEach(() => jest.restoreAllMocks())

  it('rejects a bad format with 400 and does not query the database', async () => {
    const find = jest.spyOn(Customer, 'findOne').mockImplementation(() => ({ lean: async () => null }))
    const res = await checkAccountNo('AB CD!', { currentAccountNo: 'OLD', customerId: new mongoose.Types.ObjectId() })
    assert.equal(res.error.status, 400)
    assert.equal(find.mock.calls.length, 0)
  })

  it('rejects an account number used by another customer with 409', async () => {
    jest.spyOn(Customer, 'findOne').mockImplementation(() => ({ lean: async () => ({ _id: 'other' }) }))
    const res = await checkAccountNo('ACC-1', { currentAccountNo: 'OLD', customerId: new mongoose.Types.ObjectId() })
    assert.equal(res.error.status, 409)
  })

  it('accepts a free account number and returns it trimmed', async () => {
    jest.spyOn(Customer, 'findOne').mockImplementation(() => ({ lean: async () => null }))
    const res = await checkAccountNo('  ACC-2 ', { currentAccountNo: 'OLD', customerId: new mongoose.Types.ObjectId() })
    assert.equal(res.value, 'ACC-2')
  })
})

describe('sendIfDuplicateAccount', () => {
  it('answers 409 for a duplicate account_no key error', () => {
    const res = fakeRes()
    const handled = sendIfDuplicateAccount({ code: 11000, keyPattern: { account_no: 1 } }, res)
    assert.equal(handled, true)
    assert.equal(res.statusCode, 409)
    assert.match(res.body.message, /already assigned/)
  })

  it('leaves other errors alone', () => {
    const res = fakeRes()
    assert.equal(sendIfDuplicateAccount({ code: 11000, keyPattern: { receipt_no: 1 } }, res), false)
    assert.equal(sendIfDuplicateAccount(new Error('boom'), res), false)
    assert.equal(res.statusCode, null)
  })
})
