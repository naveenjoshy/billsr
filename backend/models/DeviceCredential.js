import mongoose from 'mongoose'

export const DEVICE_CREDENTIAL_MS = 30 * 24 * 60 * 60 * 1000

// Lets the agent app sign in again after a fingerprint check, without keeping the password on the phone.
const DeviceCredentialSchema = new mongoose.Schema({
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // Only hashes are stored: the token itself exists only on the phone.
  token_hash: { type: String, required: true, unique: true },
  // Fingerprint of the password hash at enrolment, so any later password change or reset ends this credential.
  password_stamp: { type: String, required: true },
  expires_at: { type: Date, required: true },
})

DeviceCredentialSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 })
DeviceCredentialSchema.index({ user_id: 1 })

export const DeviceCredential = mongoose.model('DeviceCredential', DeviceCredentialSchema)
