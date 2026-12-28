import { jest, describe, it, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { createScheme } from '../controllers/bank.schemes.controller.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Scheme } from '../models/Scheme.js'
import { createMockRes, chain } from './helpers.js'

describe('createScheme when the audit write fails', () => {
  afterEach(() => jest.restoreAllMocks())

  it('still creates the scheme, and logs the failed audit write instead of hiding it', async () => {
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: new mongoose.Types.ObjectId() }))
    jest.spyOn(Scheme, 'create').mockImplementation(async () => ({
      _id: new mongoose.Types.ObjectId(),
      scheme_name: 'Daily',
      scheme_description: '',
      status: 'A',
      permitted_operation: 'A',
      toObject: () => ({ scheme_name: 'Daily' }),
    }))
    const auditError = new Error('audit db down')
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => {
      throw auditError
    })
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {})

    const res = createMockRes()
    await createScheme({ auth: { sub: 'u1' }, body: { scheme_name: 'Daily' } }, res)

    assert.equal(res.statusCode, 201)
    assert.equal(logged.mock.calls[0][0], 'Audit log write failed:')
    assert.equal(logged.mock.calls[0][1], auditError)
  })
})
