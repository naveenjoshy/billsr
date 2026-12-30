import { MongoMemoryReplSet } from 'mongodb-memory-server'
import mongoose from 'mongoose'

// Real MongoDB replica set in memory. Transactions need one. Set MONGOMS_SYSTEM_BINARY to use a local mongod.
export async function startReplSet() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
  await mongoose.connect(replSet.getUri(), { dbName: 'billsr_test' })
  // A transaction cannot write to a collection whose indexes are still being built, so wait for them.
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  return replSet
}

export async function stopReplSet(replSet) {
  await mongoose.disconnect()
  await replSet.stop()
}
