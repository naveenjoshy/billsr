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
        throw new Error(`Timed out waiting for transaction lock: ${key}`, { cause: err })
      }
      await sleep(retryDelayMs)
    }
  }
}

/**
 * Serializes balance read-check-write across multiple backend processes using an atomic
 * MongoDB lease lock (with TTL crash recovery) plus an in-process queue.
 * Fails closed if MongoDB is not connected.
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
  if (mongoose.connection.readyState !== 1) {
    throw new Error('Database connection is not ready to acquire transaction lock')
  }

  const deadline = Date.now() + waitTimeoutMs
  const prev = localLocks.get(key) || Promise.resolve()
  let releaseLocal
  const next = new Promise((resolve) => {
    releaseLocal = resolve
  })
  const queued = prev.then(() => next)
  localLocks.set(key, queued)

  try {
    let waitTimer
    try {
      await Promise.race([
        prev,
        new Promise((_, reject) => {
          waitTimer = setTimeout(() => {
            reject(new Error(`Timed out waiting for transaction lock: ${key}`))
          }, waitTimeoutMs)
          if (typeof waitTimer.unref === 'function') waitTimer.unref()
        }),
      ])
    } finally {
      clearTimeout(waitTimer)
    }

    const remainingWaitMs = Math.max(deadline - Date.now(), 0)
    const owner = crypto.randomBytes(16).toString('hex')
    const leaseStart = Date.now()
    let acquired = false
    let renewTimer = null

    try {
      await acquireDistributedLock(key, owner, {
        leaseMs,
        waitTimeoutMs: remainingWaitMs,
        retryDelayMs,
      })
      acquired = true
      // The lease is counted from before the request was sent, so it never looks longer than it is.
      let leaseUntil = leaseStart + leaseMs
      let leaseLost = false
      // fn checks this before each write. It needs a margin of time left, so a lease about to expire counts as lost.
      // shortcut: a stall longer than the margin inside one write can still overlap; closing that needs a DB transaction (replica set).
      const marginMs = Math.floor(leaseMs / 5)
      const holdsLease = () => !leaseLost && Date.now() + marginMs < leaseUntil
      const renewEveryMs = Math.max(Math.floor(leaseMs / 2), 1000)
      renewTimer = setInterval(() => {
        const sentAt = Date.now()
        TxLock.updateOne(
          { _id: key, owner },
          { $set: { expires_at: new Date(sentAt + leaseMs) } },
        ).then(
          (res) => {
            if (res.matchedCount === 0) leaseLost = true
            else leaseUntil = sentAt + leaseMs
          },
          () => {
            leaseLost = true
          },
        )
      }, renewEveryMs)
      if (typeof renewTimer.unref === 'function') renewTimer.unref()
      return await fn(holdsLease)
    } finally {
      if (renewTimer) clearInterval(renewTimer)
      if (acquired) {
        await TxLock.deleteOne({ _id: key, owner }).catch(() => null)
      }
    }
  } finally {
    releaseLocal()
    if (localLocks.get(key) === queued) {
      localLocks.delete(key)
    }
  }
}
