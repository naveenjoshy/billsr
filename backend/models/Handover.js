import mongoose from 'mongoose'

// Snapshot of a confirmed agent cash handover for one date window. Totals are recalculated when a receipt in it changes.
const HandoverSchema = new mongoose.Schema({
  agent_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', required: true },
  bank_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank', required: true },
  from_date: { type: Date, required: true },
  to_date: { type: Date, required: true },
  requested_to_date: { type: Date },
  collected: {
    cash: { type: Number, required: true, default: 0 },
    transfer: { type: Number, required: true, default: 0 },
  },
  payouts: {
    cash: { type: Number, required: true, default: 0 },
    transfer: { type: Number, required: true, default: 0 },
  },
  cash_in_hand: { type: Number, required: true, default: 0 },
  transaction_count: { type: Number, required: true, default: 0 },
  confirmed_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  confirmed_at: { type: Date, required: true, default: Date.now },
  bank_verified: { type: Boolean, default: false },
  bank_verified_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  bank_verified_at: { type: Date, default: null },
  bank_comment: { type: String, trim: true, maxlength: 500, default: '' },
})

// One handover record per agent per to_date; repeat confirms return the existing record.
HandoverSchema.index({ agent_id: 1, to_date: 1 }, { unique: true })
HandoverSchema.index({ agent_id: 1, requested_to_date: 1 })

export const Handover = mongoose.model('Handover', HandoverSchema)
