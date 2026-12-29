import { Customer } from '../models/Customer.js'
import { Route } from '../models/Route.js'

// Call in the transaction that moves customers to another agent. It remembers who had them, so a collection the
// old agent saved offline before the move can still be uploaded, and takes them off the old agent's routes.
export async function recordMove(customerIds, fromAgentId, session) {
  await Customer.updateMany(
    { _id: { $in: customerIds } },
    { $push: { previous_agents: { $each: [{ agent_id: fromAgentId, moved_at: new Date() }], $slice: -5 } } },
    { session },
  )
  await Route.updateMany({ agent_id: fromAgentId }, { $pull: { customer_ids: { $in: customerIds } } }, { session })
}
