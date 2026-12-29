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
  password_reset_at: { type: Date, default: null },
  first_login_at: { type: Date, default: null },
  last_login_at: { type: Date, default: null },
  audit_trail: {
    created_at: { type: Date, default: Date.now },
    modified_at: { type: Date, default: Date.now }
  }
});

export const User = mongoose.model('User', UserSchema);
