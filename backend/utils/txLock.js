import crypto from 'node:crypto'
import mongoose from 'mongoose'
import { TxLock } from '../models/TxLock.js'

const DEFAULT_LEASE_MS = 15 * 1000
const DEFAULT_WAIT_TIMEOUT_MS = 10 * 1000
const DEFAULT_RETRY_DELAY_MS = 25

// Local in-process queue avoids intra-process MongoDB polling contention before taking the distributed lease.
const localLocks = new Map()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function acquireDistributedLock(key, owner, { leaseMs, waitTimeoutMs, retryDelayMs }) {
  const deadline = Date.now() + waitTimeoutMs
  while (true) {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + leaseMs)
    try {
      await TxLock.findOneAndUpdate(
        {
          _id: key,
          $or: [{ expires_at: { $lte: now } }, { owner }],
        },
        {
          $set: { owner, expires_at: expiresAt },
        },
        { upsert: true, new: true },
      )
      return
    } catch (err) {
      // E11000 means another process holds a non-expired lease for this key.
      if (err?.code !== 11000) throw err
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for transaction lock: ${key}`)
      }
      await sleep(retryDelayMs)
    }
  }
}

/**
 * Serializes balance read-check-write across multiple backend processes using an atomic
 * MongoDB lease lock (with TTL crash recovery) plus an in-process queue.
 * Falls back to the in-process queue only when MongoDB is disconnected (e.g. unit tests).
 */
export async function withTxLock(
  key,
  fn,
  {
    leaseMs = DEFAULT_LEASE_MS,
    waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  } = {},
) {
  const prev = localLocks.get(key) || Promise.resolve()
  let releaseLocal
  const next = new Promise((resolve) => {
    releaseLocal = resolve
  })
  const queued = prev.then(() => next)
  localLocks.set(key, queued)
  await prev

  const useDistributed = mongoose.connection.readyState === 1
  const owner = useDistributed ? crypto.randomBytes(16).toString('hex') : null

  try {
    if (useDistributed) {
      await acquireDistributedLock(key, owner, { leaseMs, waitTimeoutMs, retryDelayMs })
    }
    return await fn()
  } finally {
    if (useDistributed && owner) {
      await TxLock.deleteOne({ _id: key, owner }).catch(() => null)
    }
    releaseLocal()
    if (localLocks.get(key) === queued) {
      localLocks.delete(key)
    }
  }
}
