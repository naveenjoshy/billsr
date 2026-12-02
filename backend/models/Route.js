import mongoose from 'mongoose'

// customer_ids order is the collection order the agent set.
const RouteSchema = new mongoose.Schema(
  {
    agent_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', required: true, index: true },
    bank_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank', required: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    customer_ids: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Customer' }],
  },
  { timestamps: true, versionKey: false }
)

export const Route = mongoose.model('Route', RouteSchema)
