import mongoose from 'mongoose'

const MAX_COMMIT_ATTEMPTS = 3
const COMMIT_RETRY_PAUSE_MS = 100

// Runs fn(session) in one MongoDB transaction. Use it for a change and its audit row together, so both are saved or neither is.
// fn must pass { session } to every database call it makes. fn runs exactly once: no automatic retry, because a retried
// callback would skip document saves whose changes Mongoose already cleared.
// Only the commit is retried, and only when MongoDB says the outcome is unknown (the commit may already have happened).
export async function withAuditTransaction(fn) {
  const session = await mongoose.startSession()
  try {
    session.startTransaction()
    const result = await fn(session)
    await commitWithRetry(session)
    return result
  } catch (error) {
    if (session.inTransaction()) await session.abortTransaction().catch(() => null)
    throw error
  } finally {
    await session.endSession()
  }
}

async function commitWithRetry(session) {
  for (let attempt = 1; ; attempt++) {
    try {
      await session.commitTransaction()
      return
    } catch (error) {
      if (!error.hasErrorLabel?.('UnknownTransactionCommitResult') || attempt >= MAX_COMMIT_ATTEMPTS) throw error
      await new Promise((resolve) => setTimeout(resolve, COMMIT_RETRY_PAUSE_MS))
    }
  }
}
