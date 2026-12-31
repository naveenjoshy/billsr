import mongoose from 'mongoose';

const TransactionSchema = new mongoose.Schema({
  receipt_no: { type: String, required: true },
  bank_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank', required: true },
  customer_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
  agent_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', required: true },
  scheme_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Scheme', required: true },
  transact_amt: { type: mongoose.Schema.Types.Decimal128, required: true },
  transact_type: { type: String, required: true, enum: ['D', 'W'] }, // [D]eposit, [W]ithdrawal
  transaction_status: { type: String, required: true, enum: ['A', 'C', 'P'], default: 'P' }, // [A]pproved, [C]ancelled, [P]ending
  transact_mode: { type: String, required: true, enum: ['C', 'T'], default: 'C' }, // [C]ash, [T]ransfer
  balance_snapshot: {
    opening_bal: { type: mongoose.Schema.Types.Decimal128, required: true },
    new_balance: { type: mongoose.Schema.Types.Decimal128, required: true }
  },
  cancellation_info: {
    cancellation_reason: { type: String },
    requested_at: { type: Date },
    reviewed_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewed_at: { type: Date }
  },
  collect_date: { type: Date, required: true, default: Date.now },
  // [pending]: not yet covered by a confirmed handover; [handed_over]: included in handover_id
  handover_status: { type: String, enum: ['pending', 'handed_over'], default: 'pending', required: true },
  handover_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Handover', default: null },
  client_tx_id: { type: String }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

// Compound indexes for rapid high-volume ledger queries and reports
TransactionSchema.index({ agent_id: 1, collect_date: -1 });
// Superadmin lists show the newest entries across all banks, with no other filter.
TransactionSchema.index({ collect_date: -1 });
TransactionSchema.index({ customer_id: 1, collect_date: -1 });
// Newest entry per customer and scheme (agent home balances); keeps that query from sorting all history in memory.
TransactionSchema.index({ customer_id: 1, scheme_id: 1, collect_date: -1, _id: -1 });
TransactionSchema.index({ bank_id: 1, collect_date: -1 });
// Receipt numbers are numbered per bank, so the same number can exist in two banks.
TransactionSchema.index({ bank_id: 1, receipt_no: 1 }, { unique: true });
TransactionSchema.index({ bank_id: 1, transaction_status: 1, collect_date: -1 });
TransactionSchema.index({ agent_id: 1, transaction_status: 1 });
TransactionSchema.index({ scheme_id: 1 });
TransactionSchema.index({ transact_mode: 1 });
TransactionSchema.index({ agent_id: 1, handover_status: 1, collect_date: 1 });
// Only entries that carry a phone-side id must be unique. A sparse index would also count the ones without it, as duplicates.
TransactionSchema.index(
  { agent_id: 1, client_tx_id: 1 },
  { name: 'agent_client_tx_unique', unique: true, partialFilterExpression: { client_tx_id: { $type: 'string' } } },
);

export const Transaction = mongoose.model('Transaction', TransactionSchema);

// The old sparse version of the index above rejected an agent's second entry without a phone-side id.
export async function dropLegacyClientTxIndex() {
  // Code 26: a new database has no transactions collection yet, so there is nothing to drop.
  const indexes = await Transaction.collection.indexes().catch((err) => {
    if (err?.code === 26) return [];
    throw err;
  });
  if (indexes.some((i) => i.name === 'agent_id_1_client_tx_id_1')) await Transaction.collection.dropIndex('agent_id_1_client_tx_id_1');
}
