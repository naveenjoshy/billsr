import { describe, it, afterEach } from 'node:test'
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
  afterEach((t) => {
    t.mock.restoreAll()
    if (originalReadyStateDescriptor) {
      Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDescriptor)
    }
  })

  it('acquires a MongoDB lease and deletes only its own owner on release', async (t) => {
    setConnectionReadyState(1)

    let capturedOwner = null
    const findUpdateMock = t.mock.method(TxLock, 'findOneAndUpdate', async (filter, update) => {
      capturedOwner = update.$set.owner
      assert.equal(filter._id, 'cust1_sch1')
      return { _id: 'cust1_sch1', owner: capturedOwner }
    })
    const deleteMock = t.mock.method(TxLock, 'deleteOne', async () => ({ deletedCount: 1 }))

    const result = await withTxLock('cust1_sch1', async () => 'ok')

    assert.equal(result, 'ok')
    assert.equal(findUpdateMock.mock.callCount(), 1)
    assert.equal(deleteMock.mock.callCount(), 1)
    assert.deepEqual(deleteMock.mock.calls[0].arguments[0], {
      _id: 'cust1_sch1',
      owner: capturedOwner,
    })
  })

  it('retries on E11000 contention and succeeds when the other process releases', async (t) => {
    setConnectionReadyState(1)

    let attempts = 0
    t.mock.method(TxLock, 'findOneAndUpdate', async () => {
      attempts += 1
      if (attempts < 3) {
        const err = new Error('E11000 duplicate key error')
        err.code = 11000
        throw err
      }
      return { _id: 'cust2_sch2' }
    })
    const deleteMock = t.mock.method(TxLock, 'deleteOne', async () => ({ deletedCount: 1 }))

    const result = await withTxLock('cust2_sch2', async () => 42, {
      retryDelayMs: 5,
      waitTimeoutMs: 500,
    })

    assert.equal(result, 42)
    assert.equal(attempts, 3)
    assert.equal(deleteMock.mock.callCount(), 1)
  })

  it('throws a timeout error if the distributed lock stays held past waitTimeoutMs', async (t) => {
    setConnectionReadyState(1)

    t.mock.method(TxLock, 'findOneAndUpdate', async () => {
      const err = new Error('E11000 duplicate key error')
      err.code = 11000
      throw err
    })
    const deleteMock = t.mock.method(TxLock, 'deleteOne', async () => ({ deletedCount: 0 }))

    await assert.rejects(
      () => withTxLock('cust3_sch3', async () => 'never', { retryDelayMs: 5, waitTimeoutMs: 20 }),
      /Timed out waiting for transaction lock: cust3_sch3/,
    )
    assert.equal(deleteMock.mock.callCount(), 0)
  })

  it('fails closed when MongoDB is not connected', async () => {
    setConnectionReadyState(0)
    await assert.rejects(
      () => withTxLock('cust4_sch4', async () => 'never'),
      /Database connection is not ready/,
    )
  })

  it('times out waiting on the in-process queue if an earlier holder hangs', async (t) => {
    setConnectionReadyState(1)
    t.mock.method(TxLock, 'findOneAndUpdate', async () => ({ _id: 'cust5_sch5' }))
    t.mock.method(TxLock, 'deleteOne', async () => ({ deletedCount: 1 }))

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
})
