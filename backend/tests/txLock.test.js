import { jest, describe, it, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'
import { TxLock } from '../models/TxLock.js'
import { withLeases, LOCK_TIMEOUT } from '../utils/txLock.js'

const busy = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 })

function mockLeases({ owned = true } = {}) {
  jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => ({}))
  jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({}))
  return jest.spyOn(TxLock, 'updateOne').mockImplementation(async () => ({ matchedCount: owned ? 1 : 0 }))
}

afterEach(() => jest.restoreAllMocks())

describe('withLeases', () => {
  it('takes leases in sorted order and releases every one when fn throws', async () => {
    const taken = []
    mockLeases()
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async (filter) => {
      taken.push(filter._id)
      return {}
    })
    const released = []
    jest.spyOn(TxLock, 'deleteOne').mockImplementation(async (filter) => {
      released.push(filter._id)
      return {}
    })

    await assert.rejects(
      withLeases(['c_s2', 'c_s1'], async () => {
        throw new Error('boom')
      }),
      /boom/,
    )

    assert.deepEqual(taken, ['c_s1', 'c_s2'])
    assert.deepEqual(released.sort(), ['c_s1', 'c_s2'])
  })

  it('shares one deadline across all keys, so busy keys fail in about one wait, not one per key', async () => {
    mockLeases()
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => {
      throw busy()
    })

    const started = Date.now()
    await assert.rejects(
      withLeases(['a', 'b', 'c'], async () => 'never', { waitTimeoutMs: 100, retryDelayMs: 10 }),
      (err) => err.code === LOCK_TIMEOUT,
    )
    const elapsed = Date.now() - started
    assert.ok(elapsed < 500, `waited ${elapsed}ms; a per-key wait would take about 300ms`)
  })

  it('does not run fn when a lease was lost, and answers LOCK_TIMEOUT', async () => {
    mockLeases({ owned: false })
    const fn = jest.fn(async () => 'ran')

    await assert.rejects(withLeases(['k'], fn), (err) => err.code === LOCK_TIMEOUT)
    assert.equal(fn.mock.calls.length, 0)
  })

  it('keeps held leases renewed while fn runs, and stops renewing after it returns', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    try {
      const updates = mockLeases()
      // 2s lease renews about every 1s.
      const run = withLeases(['k'], () => new Promise((resolve) => setTimeout(resolve, 1300)), { leaseMs: 2000 })
      await jest.advanceTimersByTimeAsync(1300)
      await run
      const during = updates.mock.calls.length
      assert.ok(during >= 2, `expected a renewal while fn ran, got ${during} lease updates`)

      await jest.advanceTimersByTimeAsync(1200)
      assert.equal(updates.mock.calls.length, during, 'renewal kept running after release')
    } finally {
      jest.useRealTimers()
    }
  })
})
