import crypto from 'node:crypto'
import mongoose from 'mongoose'
import { TxLock } from '../models/TxLock.js'
import { HTTP_STATUS } from '../constants/httpConstants.js'

const DEFAULT_LEASE_MS = 15 * 1000
const DEFAULT_WAIT_TIMEOUT_MS = 10 * 1000
const DEFAULT_RETRY_DELAY_MS = 25

// Local in-process queue avoids intra-process MongoDB polling contention before taking the distributed lease.
const localLocks = new Map()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Callers check err.code === LOCK_TIMEOUT to tell a busy lock (retry later) from a real failure.
export const LOCK_TIMEOUT = 'LOCK_TIMEOUT'
function lockTimeoutError(key, cause) {
  const err = new Error(`Timed out waiting for transaction lock: ${key}`, cause ? { cause } : undefined)
  err.code = LOCK_TIMEOUT
  return err
}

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
        { upsert: true, returnDocument: 'after' },
      )
      return
    } catch (err) {
      // E11000 means another process holds a non-expired lease for this key.
      if (err?.code !== 11000) throw err
      if (Date.now() >= deadline) {
        throw lockTimeoutError(key, err)
      }
      await sleep(retryDelayMs)
    }
  }
}

// Renews the lease and runs fn in one MongoDB transaction. Another process taking the lease must
// write the same TxLock document, so it waits until this transaction ends. If our lease was already
// taken, the renewal matches nothing and nothing is written.
async function runInLeaseTransaction(key, owner, leaseMs, fn) {
  const session = await mongoose.startSession()
  try {
    return await session.withTransaction(async () => {
      const held = await TxLock.updateOne(
        { _id: key, owner },
        { $set: { expires_at: new Date(Date.now() + leaseMs) } },
        { session },
      )
      if (held.matchedCount === 0) throw new Error(`Transaction lock was lost before the write: ${key}`)
      return fn(session)
    })
  } finally {
    await session.endSession()
  }
}

// Keeps the given leases alive: renews every key from getKeys() on a timer. Returns a function that stops it.
function renewLeases(getKeys, owner, leaseMs) {
  const timer = setInterval(() => {
    for (const key of getKeys()) {
      TxLock.updateOne({ _id: key, owner }, { $set: { expires_at: new Date(Date.now() + leaseMs) } }).catch(() => null)
    }
  }, Math.max(Math.floor(leaseMs / 2), 1000))
  if (typeof timer.unref === 'function') timer.unref()
  return () => clearInterval(timer)
}

/**
 * Serializes balance read-check-write across backend processes using an atomic MongoDB lease
 * (with TTL crash recovery) plus an in-process queue. fn runs inside a MongoDB transaction and
 * receives its session; every database call in fn must pass { session }.
 * Needs a replica set (MongoDB transactions). Fails closed if MongoDB is not connected.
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
            reject(lockTimeoutError(key))
          }, waitTimeoutMs)
          if (typeof waitTimer.unref === 'function') waitTimer.unref()
        }),
      ])
    } finally {
      clearTimeout(waitTimer)
    }

    const remainingWaitMs = Math.max(deadline - Date.now(), 0)
    const owner = crypto.randomBytes(16).toString('hex')
    let acquired = false
    let stopRenewal = null

    try {
      await acquireDistributedLock(key, owner, {
        leaseMs,
        waitTimeoutMs: remainingWaitMs,
        retryDelayMs,
      })
      acquired = true
      stopRenewal = renewLeases(() => [key], owner, leaseMs)
      return await runInLeaseTransaction(key, owner, leaseMs, fn)
    } finally {
      if (stopRenewal) stopRenewal()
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

// Holds the distributed leases for several keys (no transaction) while fn runs, so other writers
// on those keys wait. Keys are taken in sorted order so two callers cannot wait on each other.
// Held leases are renewed while later keys are awaited and while fn runs, and all waits share one deadline.
// Before fn runs, every lease is confirmed still ours; if one was lost, this throws LOCK_TIMEOUT.
// shortcut: the lease is checked only before fn, not at commit; a database stall over leaseMs during fn can let a posting run, upgrade to a commit-time check if stalls get that long.
export async function withLeases(keys, fn, { leaseMs = DEFAULT_LEASE_MS, waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS, retryDelayMs = DEFAULT_RETRY_DELAY_MS } = {}) {
  const owner = crypto.randomBytes(16).toString('hex')
  const deadline = Date.now() + waitTimeoutMs
  const held = []
  const stopRenewal = renewLeases(() => held, owner, leaseMs)
  try {
    for (const key of [...new Set(keys)].sort()) {
      await acquireDistributedLock(key, owner, { leaseMs, waitTimeoutMs: Math.max(deadline - Date.now(), 0), retryDelayMs })
      held.push(key)
    }
    const confirmed = await Promise.all(held.map((key) => TxLock.updateOne({ _id: key, owner }, { $set: { expires_at: new Date(Date.now() + leaseMs) } })))
    if (confirmed.some((r) => r.matchedCount === 0)) {
      const err = new Error('Transaction lock was lost before the work ran')
      err.code = LOCK_TIMEOUT
      throw err
    }
    return await fn()
  } finally {
    stopRenewal()
    await Promise.all(held.map((key) => TxLock.deleteOne({ _id: key, owner }).catch(() => null)))
  }
}

// Answers 503 when the lock could not be taken in time, so the client can retry.
export function sendIfLockBusy(error, res) {
  if (error?.code !== LOCK_TIMEOUT) return false
  res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ message: 'Another change to this record is being saved. Please try again.' })
  return true
}
