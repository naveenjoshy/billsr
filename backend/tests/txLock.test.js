import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { TxLock } from '../models/TxLock.js'
import { withTxLock } from '../utils/txLock.js'

const originalReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

function setConnectionReadyState(val) {
  Object.defineProperty(mongoose.connection, 'readyState', {
    get: () => val,
    configurable: true,
  })
}

describe('distributed withTxLock', () => {
  beforeEach(() => {
    // The lease renewal runs inside a transaction; these unit tests only check the lock around it.
    jest.spyOn(TxLock, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
      withTransaction: async (fn) => fn(),
      endSession: async () => {},
    }))
  })
  afterEach(() => {
    jest.restoreAllMocks()
    if (originalReadyStateDescriptor) {
      Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDescriptor)
    }
  })

  it('reports a busy lock as LOCK_TIMEOUT so callers can ask the client to retry', async () => {
    setConnectionReadyState(1)
    // Another process holds an unexpired lease, so every attempt is a duplicate-key error.
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    })
    const fn = jest.fn()

    await assert.rejects(
      withTxLock('cust1_sch1', fn, { waitTimeoutMs: 50, retryDelayMs: 5 }),
      (err) => err.code === 'LOCK_TIMEOUT',
    )
    assert.equal(fn.mock.calls.length, 0)
  })

  it('acquires a MongoDB lease and deletes only its own owner on release', async () => {
    setConnectionReadyState(1)

    let capturedOwner = null
    const findUpdateMock = jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async (filter, update) => {
      capturedOwner = update.$set.owner
      assert.equal(filter._id, 'cust1_sch1')
      return { _id: 'cust1_sch1', owner: capturedOwner }
    })
    const deleteMock = jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))

    const result = await withTxLock('cust1_sch1', async () => 'ok')

    assert.equal(result, 'ok')
    assert.equal(findUpdateMock.mock.calls.length, 1)
    assert.equal(deleteMock.mock.calls.length, 1)
    assert.deepEqual(deleteMock.mock.calls[0][0], {
      _id: 'cust1_sch1',
      owner: capturedOwner,
    })
  })

  it('retries on E11000 contention and succeeds when the other process releases', async () => {
    setConnectionReadyState(1)

    let attempts = 0
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => {
      attempts += 1
      if (attempts < 3) {
        const err = new Error('E11000 duplicate key error')
        err.code = 11000
        throw err
      }
      return { _id: 'cust2_sch2' }
    })
    const deleteMock = jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))

    const result = await withTxLock('cust2_sch2', async () => 42, {
      retryDelayMs: 5,
      waitTimeoutMs: 500,
    })

    assert.equal(result, 42)
    assert.equal(attempts, 3)
    assert.equal(deleteMock.mock.calls.length, 1)
  })

  it('throws a timeout error if the distributed lock stays held past waitTimeoutMs', async () => {
    setConnectionReadyState(1)

    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => {
      const err = new Error('E11000 duplicate key error')
      err.code = 11000
      throw err
    })
    const deleteMock = jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({ deletedCount: 0 }))

    await assert.rejects(
      () => withTxLock('cust3_sch3', async () => 'never', { retryDelayMs: 5, waitTimeoutMs: 20 }),
      /Timed out waiting for transaction lock: cust3_sch3/,
    )
    assert.equal(deleteMock.mock.calls.length, 0)
  })

  it('fails closed when MongoDB is not connected', async () => {
    setConnectionReadyState(0)
    await assert.rejects(
      () => withTxLock('cust4_sch4', async () => 'never'),
      /Database connection is not ready/,
    )
  })

  it('times out waiting on the in-process queue if an earlier holder hangs', async () => {
    setConnectionReadyState(1)
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => ({ _id: 'cust5_sch5' }))
    jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))

    let releaseFirst
    const firstDone = new Promise((resolve) => {
      releaseFirst = resolve
    })

    const first = withTxLock('cust5_sch5', () => firstDone, { waitTimeoutMs: 500 })

    await assert.rejects(
      () => withTxLock('cust5_sch5', async () => 'never', { waitTimeoutMs: 25 }),
      /Timed out waiting for transaction lock: cust5_sch5/,
    )

    releaseFirst('ok')
    assert.equal(await first, 'ok')
  })

  it('does not run the callback when another process took the lease first', async () => {
    setConnectionReadyState(1)
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => ({ _id: 'cust3_sch3' }))
    jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))
    jest.spyOn(TxLock, 'updateOne').mockImplementation(async () => ({ matchedCount: 0 }))
    const callback = jest.fn(async () => 'written')

    await assert.rejects(withTxLock('cust3_sch3', callback), /lock was lost/)

    assert.equal(callback.mock.calls.length, 0)
  })

  it('runs the callback inside a transaction and passes it the session', async () => {
    setConnectionReadyState(1)
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => ({ _id: 'cust4_sch4' }))
    jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))
    jest.spyOn(TxLock, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    const session = { withTransaction: jest.fn(async (fn) => fn()), endSession: jest.fn(async () => {}) }
    jest.spyOn(mongoose, 'startSession').mockImplementation(async () => session)

    const seen = await withTxLock('cust4_sch4', async (s) => s)

    assert.equal(seen, session)
    assert.equal(session.withTransaction.mock.calls.length, 1)
    assert.equal(session.endSession.mock.calls.length, 1)
  })
})
