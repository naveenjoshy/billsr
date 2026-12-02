// Per-(customer, scheme) in-process mutex to serialize balance read-check-write.
// IMPORTANT: Single-process only. Do NOT run multiple backend replicas/PM2 cluster instances
// until this is migrated to MongoDB replica-set transactions (session.withTransaction).
const txLocks = new Map()

export async function withTxLock(key, fn) {
  const prev = txLocks.get(key) || Promise.resolve()
  let release
  const next = new Promise((resolve) => {
    release = resolve
  })
  const queued = prev.then(() => next)
  txLocks.set(key, queued)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (txLocks.get(key) === queued) {
      txLocks.delete(key)
    }
  }
}
