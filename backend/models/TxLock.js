import mongoose from 'mongoose'

const TxLockSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  owner: { type: String, required: true },
  expires_at: { type: Date, required: true },
})

TxLockSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 })

export const TxLock = mongoose.model('TxLock', TxLockSchema)
