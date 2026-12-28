import mongoose from 'mongoose'

// Runs fn(session) in one MongoDB transaction. Use it for a change and its audit row together, so both are saved or neither is.
// fn must pass { session } to every database call it makes. It can run more than once if MongoDB retries the transaction,
// so compute "previous" values before calling this.
export async function withAuditTransaction(fn) {
  const session = await mongoose.startSession()
  try {
    let result
    await session.withTransaction(async () => {
      result = await fn(session)
    })
    return result
  } finally {
    await session.endSession()
  }
}
