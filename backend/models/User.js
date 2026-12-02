import mongoose from 'mongoose';

const UserSchema = new mongoose.Schema({
  userID: { type: String, required: true, unique: true, trim: true },
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, trim: true, lowercase: true },
  email_verified: { type: Boolean, default: false },
  email_verified_at: { type: Date, default: null },
  password_hash: { type: String, required: true },
  role: { type: String, required: true, enum: ['Superadmin', 'Bank', 'Agent'] },
  is_active: { type: Boolean, default: true },
  first_login_at: { type: Date, default: null },
  last_login_at: { type: Date, default: null },
  reset_otp_attempts: { type: Number, default: 0 },
  reset_otp_locked_until: { type: Date, default: null },
  failed_login_attempts: { type: Number, default: 0 },
  login_locked_until: { type: Date, default: null },
  audit_trail: {
    created_at: { type: Date, default: Date.now },
    modified_at: { type: Date, default: Date.now }
  }
});

export const User = mongoose.model('User', UserSchema);
