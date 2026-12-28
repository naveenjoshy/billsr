import mongoose from 'mongoose';

// One counter document (_id 'receipt') numbers every receipt, so receipt numbers never repeat across banks.
const ReceiptCounterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
}, { versionKey: false });

export const ReceiptCounter = mongoose.model('ReceiptCounter', ReceiptCounterSchema, 'receipt_counters');
