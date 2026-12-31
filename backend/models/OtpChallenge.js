import mongoose from 'mongoose'

const OtpChallengeSchema = new mongoose.Schema({
  channel: { type: String, enum: ['email'], required: true, default: 'email' },
  target: { type: String, required: true, trim: true, lowercase: true },
  purpose: {
    type: String,
    enum: [
      'customer_onboard',
      'customer_email_change',
      'bank_onboard',
      'agent_onboard',
      'user_email_change',
      'password_reset',
      'customer_login',
    ],
    required: true,
  },
  code_hash: { type: String, required: true },
  // The browser that asked for a customer sign-in code; only it can guess that code.
  requester: { type: String },
  attempts: { type: Number, default: 0 },
  // A customer signing in has no User record.
  requested_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required() { return this.purpose !== 'customer_login' },
  },
  created_at: { type: Date, default: Date.now },
  expires_at: { type: Date, required: true },
})

OtpChallengeSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 })
OtpChallengeSchema.index({ requested_by: 1, target: 1, purpose: 1, created_at: -1 })

export const OtpChallenge = mongoose.model('OtpChallenge', OtpChallengeSchema)
