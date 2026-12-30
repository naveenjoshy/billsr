import mongoose from 'mongoose';

const CustomerSchema = new mongoose.Schema({
  agent_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', required: true },
  bank_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank', required: true },
  // Recent earlier agents, for collections they saved offline before the move (see utils/customerMoves.js).
  previous_agents: [{ _id: false, agent_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent' }, moved_at: Date }],
  account_no: { type: String, trim: true, required: true }, // unique customer ID within a bank
  type: { type: String },
  name: { type: String, required: true, trim: true },
  address: { type: String },
  customer_photo_url: { type: String },
  phone: { type: String, required: true },
  email: { type: String },
  email_verified: { type: Boolean, default: false },
  email_verified_at: { type: Date, default: null },
  shop_name: { type: String },
  location: {
    type: { type: String, enum: ['Point'] },
    coordinates: { type: [Number] } // [longitude, latitude]
  },
  shop_photo_url: { type: String },
  status: { type: String, enum: ['A', 'P', 'I', 'R'], default: 'P' }, // [A]ctive, [P]ending approval, [I]nactive/Deactivated, [R]ejected
  approval_status: {
    type: String,
    enum: ['PENDING_ENROLLMENT', 'PENDING_UPDATE', 'APPROVED', 'REJECTED'],
    default: 'PENDING_ENROLLMENT'
  },
  is_approved: { type: Boolean, default: false },
  approved_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  approved_at: { type: Date },
  rejection_reason: { type: String },
  deactivation_reason: { type: String },
  pending_update: { type: mongoose.Schema.Types.Mixed, default: null }, // Proposed changes awaiting bank authorization
  audit_trail: {
    created_at: { type: Date, default: Date.now },
    created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    modified_at: { type: Date, default: Date.now },
    modified_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

// Spatial index initialization for handling neighborhood map boundaries
CustomerSchema.index({ location: '2dsphere' });

// Query optimization indexes for frequent agent, bank, and approval queries
CustomerSchema.index({ agent_id: 1, status: 1 });
CustomerSchema.index({ bank_id: 1, status: 1 });
CustomerSchema.index({ approval_status: 1 });
CustomerSchema.index({ phone: 1 });
// The photo ownership check looks a key up across all four places it can be stored.
for (const field of ['customer_photo_url', 'shop_photo_url', 'pending_update.customer_photo_url', 'pending_update.shop_photo_url']) {
  CustomerSchema.index({ [field]: 1 }, { sparse: true });
}
// Customer portal sign-in looks records up by email, ignoring letter case.
CustomerSchema.index({ email: 1 }, { collation: { locale: 'en', strength: 2 } });
CustomerSchema.index({ name: 'text', shop_name: 'text' });
// Partial filter lets legacy rows without an account number exist (the one-time backfill has been removed)
CustomerSchema.index(
  { bank_id: 1, account_no: 1 },
  { unique: true, partialFilterExpression: { account_no: { $type: 'string' } } }
);

export const Customer = mongoose.model('Customer', CustomerSchema);
