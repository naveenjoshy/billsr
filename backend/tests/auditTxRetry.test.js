import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { withAuditTransaction } from '../utils/auditTx.js'

const transientError = () => Object.assign(new Error('write conflict'), { hasErrorLabel: (label) => label === 'TransientTransactionError' })

afterEach(() => jest.restoreAllMocks())

function stubSession() {
  jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
    startTransaction() {},
    commitTransaction: async () => {},
    abortTransaction: async () => {},
    inTransaction: () => false,
    endSession: async () => {},
  }))
}

describe('withAuditTransaction', () => {
  it('re-runs the body once after a transient conflict when retry is asked for', async () => {
    stubSession()
    let calls = 0
    const result = await withAuditTransaction(async () => {
      calls += 1
      if (calls === 1) throw transientError()
      return 'saved'
    }, { retryTransient: true })
    assert.equal(result, 'saved')
    assert.equal(calls, 2)
  })

  it('does not re-run the body by default, so Mongoose document saves are never skipped on a retry', async () => {
    stubSession()
    let calls = 0
    await assert.rejects(withAuditTransaction(async () => {
      calls += 1
      throw transientError()
    }))
    assert.equal(calls, 1)
  })
})
