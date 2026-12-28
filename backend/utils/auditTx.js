import mongoose from 'mongoose'

// Runs fn(session) in one MongoDB transaction. Use it for a change and its audit row together, so both are saved or neither is.
// fn must pass { session } to every database call it makes. It runs exactly once: no automatic retry, because a retried
// callback would skip document saves whose changes Mongoose already cleared. A temporary error comes back as a failure.
export async function withAuditTransaction(fn) {
  const session = await mongoose.startSession()
  try {
    session.startTransaction()
    const result = await fn(session)
    await session.commitTransaction()
    return result
  } catch (error) {
    if (session.inTransaction()) await session.abortTransaction().catch(() => null)
    throw error
  } finally {
    await session.endSession()
  }
}
