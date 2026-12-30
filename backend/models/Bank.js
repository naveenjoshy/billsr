import mongoose from 'mongoose';

const BankSchema = new mongoose.Schema({
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  bank_name: { type: String, required: true, trim: true },
  address: { type: String, required: true },
  phone: { type: String, required: true },
  name_ceo: { type: String },
  designation: { type: String },
  license_expiry: { type: Date, required: true },
  // Filled into the Add Agent form; each agent keeps their own values afterwards.
  agent_defaults: {
    cash_holding_limit: { type: Number },
    cash_holding_days: { type: Number }
  },
  compliance_status: {
    account_status: { type: String, required: true, enum: ['Active', 'Grace', 'Suspended'], default: 'Active' },
    grace_period_end: { type: Date },
    suspended_at: { type: Date },
    // The latest period this bank was blocked, so collections queued then can still be uploaded.
    block_from: { type: Date },
    block_until: { type: Date },
    last_renewal_reminder_sent: { type: Date }
  },
  audit_trail: {
    created_at: { type: Date, default: Date.now },
    created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    modified_at: { type: Date, default: Date.now },
    modified_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
  }
});

export const Bank = mongoose.model('Bank', BankSchema);
