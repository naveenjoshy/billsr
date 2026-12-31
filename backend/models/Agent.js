import mongoose from 'mongoose';

const AgentSchema = new mongoose.Schema({
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  bank_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank', required: true },
  address: { type: String, required: true },
  phone_no: { type: String, required: true },
  agent_photo_url: { type: String },
  agent_id_url: { type: String },
  agent_id_number: { type: String },
  agent_id_type: { type: String },
  // Three-letter code printed in receipt numbers. Unique within a bank; never shown elsewhere.
  receipt_code: { type: String, match: /^[A-Z]{3}$/ },
  password_reset_flag: { type: Boolean, default: true },
  last_password_change_date: { type: Date },
  // Deprecated: User.is_active is the source of truth for suspension; drop Agent.status after migration.
  status: { type: String, enum: ['Active', 'Suspended'], default: 'Active' },
  cash_holding_limit: { type: mongoose.Schema.Types.Decimal128, required: true },
  cash_holding_days: { type: Number, required: true }, // Representing integer parameters
  last_handover_date: { type: Date, default: null }, // Date of last completed cash handover
  // The approved phone and the latest phone asking to replace it. Only a hash of each phone's ID is stored.
  // used_at is written by each sign-in, so it conflicts with a phone removal running at the same time.
  device: { hash: String, name: String, at: Date, used_at: Date },
  device_request: { hash: String, name: String, at: Date },
  pending_update: {
    name: { type: String },
    email: { type: String },
    phone_no: { type: String },
    address: { type: String },
    agent_id_type: { type: String },
    agent_id_number: { type: String },
    requested_at: { type: Date },
  },
  audit_trail: {
    created_at: { type: Date, default: Date.now },
    created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    modified_at: { type: Date, default: Date.now },
    modified_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
  }
});

AgentSchema.index({ bank_id: 1, status: 1 });
AgentSchema.index(
  { bank_id: 1, receipt_code: 1 },
  { unique: true, partialFilterExpression: { receipt_code: { $exists: true } } },
);

export const Agent = mongoose.model('Agent', AgentSchema);
