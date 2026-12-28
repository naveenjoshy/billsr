import mongoose from 'mongoose';

// One counter document per bank (_id 'receipt:<bankId>') numbers that bank's receipts. Receipt numbers are unique per bank.
const ReceiptCounterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
}, { versionKey: false });

export const ReceiptCounter = mongoose.model('ReceiptCounter', ReceiptCounterSchema, 'receipt_counters');
