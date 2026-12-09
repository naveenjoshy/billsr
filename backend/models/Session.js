import mongoose from 'mongoose'

export const SESSION_INACTIVITY_MS = 10 * 60 * 1000 // 10 minutes

export const SESSION_COOKIE_OPTS = {
  httpOnly: true,
  sameSite: 'strict',
  secure: true,
  path: '/',
}

const SessionSchema = new mongoose.Schema({
  session_id: { type: String, required: true, unique: true },
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  last_activity_at: { type: Date, required: true, default: Date.now },
  expires_at: { type: Date, required: true },
  // Set when a renewal replaces this session: it may renew once more, but no longer counts as a login.
  superseded: { type: Boolean, default: false },
})

SessionSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 })
SessionSchema.index({ user_id: 1 })

export const Session = mongoose.model('Session', SessionSchema)
