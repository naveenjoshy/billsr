import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { withAuditTransaction } from '../utils/auditTx.js'

const unknownCommit = () => Object.assign(new Error('commit outcome unknown'), {
  hasErrorLabel: (label) => label === 'UnknownTransactionCommitResult',
})

function fakeSession(commitErrors = []) {
  const state = { inTx: false }
  const session = {
    startTransaction: jest.fn(() => { state.inTx = true }),
    commitTransaction: jest.fn(async () => {
      if (commitErrors.length) throw commitErrors.shift()
      state.inTx = false
    }),
    abortTransaction: jest.fn(async () => { state.inTx = false }),
    inTransaction: () => state.inTx,
    endSession: jest.fn(async () => {}),
  }
  jest.spyOn(mongoose, 'startSession').mockImplementation(async () => session)
  return session
}

describe('withAuditTransaction', () => {
  afterEach(() => jest.restoreAllMocks())

  it('commits once on success, passes the session, and returns the callback result', async () => {
    const session = fakeSession()
    const result = await withAuditTransaction(async (s) => {
      assert.equal(s, session)
      return 'saved'
    })
    assert.equal(result, 'saved')
    assert.equal(session.commitTransaction.mock.calls.length, 1)
    assert.equal(session.abortTransaction.mock.calls.length, 0)
    assert.equal(session.endSession.mock.calls.length, 1)
  })

  it('aborts and rethrows when the callback fails, so a failed audit write is not reported as success', async () => {
    const session = fakeSession()
    const auditError = new Error('audit write failed')
    await assert.rejects(withAuditTransaction(async () => { throw auditError }), /audit write failed/)
    assert.equal(session.commitTransaction.mock.calls.length, 0)
    assert.equal(session.abortTransaction.mock.calls.length, 1)
    assert.equal(session.endSession.mock.calls.length, 1)
  })

  it('retries the commit when the outcome is unknown, and succeeds if a later try works', async () => {
    const session = fakeSession([unknownCommit()])
    await withAuditTransaction(async () => 'ok')
    assert.equal(session.commitTransaction.mock.calls.length, 2)
  })

  it('gives up after three unknown-outcome commits and throws the last error', async () => {
    const session = fakeSession([unknownCommit(), unknownCommit(), unknownCommit()])
    await assert.rejects(withAuditTransaction(async () => 'ok'), /commit outcome unknown/)
    assert.equal(session.commitTransaction.mock.calls.length, 3)
  })

  it('does not retry a commit error that is not an unknown outcome', async () => {
    const session = fakeSession([new Error('write conflict')])
    await assert.rejects(withAuditTransaction(async () => 'ok'), /write conflict/)
    assert.equal(session.commitTransaction.mock.calls.length, 1)
  })
})
