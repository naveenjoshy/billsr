import mongoose from 'mongoose';

const SchemeSchema = new mongoose.Schema({
  bank_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank', required: true },
  scheme_name: { type: String, required: true, trim: true },
  scheme_description: { type: String },
  default_monthly_target: { type: mongoose.Schema.Types.Decimal128, default: 15000 },
  status: { type: String, required: true, enum: ['A', 'S'], default: 'A' }, // 'A'ctive, 'S'uspended
  permitted_operation: { type: String, required: true, enum: ['A', 'S'], default: 'A' },
  // true: opening balance starts at 0 on the 1st of each month
  reset_opening_monthly: { type: Boolean, default: false },
  receipt_config: {
    fields: [{
      field_name: { type: String, required: true },
      data_type: { type: String, required: true },
      is_mandatory: { type: Boolean, default: false },
      print_order: { type: Number }
    }]
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

SchemeSchema.index({ bank_id: 1, status: 1 });

export const Scheme = mongoose.model('Scheme', SchemeSchema);
