import mongoose from 'mongoose';

const DAY_MS = 24 * 60 * 60 * 1000;
// Collection (transaction) records are kept one year; every other record is kept seven years.
const KEEP_TRANSACTION_MS = 365 * DAY_MS;
const KEEP_OTHER_MS = 7 * 365 * DAY_MS;

const AuditLogSchema = new mongoose.Schema({
  bank_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank', default: null },
  collection_name: { type: String, required: true },
  document_id: { type: mongoose.Schema.Types.ObjectId, required: true },
  description: { type: String, required: true },
  changed_field: { type: String },
  previous_value: { type: mongoose.Schema.Types.Mixed },
  new_value: { type: mongoose.Schema.Types.Mixed },
  updated_date: { type: Date, default: Date.now },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // The database deletes each row once its own expiry date passes.
  expires_at: { type: Date, required: true },
});

// Sets expires_at from the row's kind (runs before validation on create, insertMany and save).
AuditLogSchema.pre('validate', function setExpiry() {
  if (this.expires_at) return;
  const keep = this.collection_name === 'transactions' ? KEEP_TRANSACTION_MS : KEEP_OTHER_MS;
  this.expires_at = new Date((this.updated_date ?? new Date()).getTime() + keep);
});

AuditLogSchema.index({ bank_id: 1, collection_name: 1, updated_date: -1 });
AuditLogSchema.index({ updated_date: -1 });
AuditLogSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export const AUDIT_KEEP_TRANSACTION_MS = KEEP_TRANSACTION_MS;
export const AUDIT_KEEP_OTHER_MS = KEEP_OTHER_MS;
export const AuditLog = mongoose.model('AuditLog', AuditLogSchema);
