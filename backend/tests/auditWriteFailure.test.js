import { jest, describe, it, beforeEach, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { createScheme } from '../controllers/bank.schemes.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Scheme } from '../models/Scheme.js'
import { createMockRes, chain } from './helpers.js'
import { stubDistributedTxLock, restoreDistributedTxLock } from './distributedLockStub.js'

describe('createScheme when the audit write fails', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => {
    restoreDistributedTxLock()
    jest.restoreAllMocks()
  })

  it('fails the request instead of reporting the scheme as created', async () => {
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: new mongoose.Types.ObjectId() }))
    jest.spyOn(Scheme, 'create').mockImplementation(async () => [{
      _id: new mongoose.Types.ObjectId(),
      scheme_name: 'Daily',
      scheme_description: '',
      status: 'A',
      permitted_operation: 'A',
      toObject: () => ({ scheme_name: 'Daily' }),
    }])
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => {
      throw new Error('audit db down')
    })
    jest.spyOn(console, 'error').mockImplementation(() => {})

    const res = createMockRes()
    await createScheme({ auth: { sub: 'u1' }, body: { scheme_name: 'Daily' } }, res)

    assert.equal(res.statusCode, 500)
    assert.equal(res.body.scheme, undefined)
  })
})
