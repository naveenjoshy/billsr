import mongoose from 'mongoose'

// One row per email per India day: codes emailed since the last sign-in, and sign-ins made.
const CustomerLoginLimitSchema = new mongoose.Schema({
  _id: { type: String },
  codes: { type: Number, default: 0 },
  logins: { type: Number, default: 0 },
  sent_at: { type: Date },
  expires_at: { type: Date, required: true },
})

CustomerLoginLimitSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 })

export const CustomerLoginLimit = mongoose.model('CustomerLoginLimit', CustomerLoginLimitSchema)
