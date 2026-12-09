import mongoose from 'mongoose';

const AuditLogSchema = new mongoose.Schema({
  bank_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank', default: null },
  collection_name: { type: String, required: true },
  document_id: { type: mongoose.Schema.Types.ObjectId, required: true },
  description: { type: String, required: true },
  changed_field: { type: String },
  previous_value: { type: mongoose.Schema.Types.Mixed },
  new_value: { type: mongoose.Schema.Types.Mixed },
  updated_date: { type: Date, default: Date.now },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
});

AuditLogSchema.index({ bank_id: 1, collection_name: 1, updated_date: -1 });
AuditLogSchema.index({ updated_date: -1 });
// Rows are kept for 7 years, then the database deletes them automatically.
AuditLogSchema.index({ updated_date: 1 }, { expireAfterSeconds: 7 * 365 * 24 * 60 * 60 });

export const AuditLog = mongoose.model('AuditLog', AuditLogSchema);
