import { Transaction } from '../models/Transaction.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Customer } from '../models/Customer.js'

// The newest live entry for the outer customer, read from the end of the index instead of from all history.
const newestEntry = (extra = {}, match = {}) => ({
  $lookup: {
    from: Transaction.collection.name,
    localField: extra.localField ?? '_id',
    foreignField: 'customer_id',
    ...(extra.let && { let: extra.let }),
    pipeline: [
      { $match: { ...match, transaction_status: { $ne: 'C' }, 'balance_snapshot.new_balance': { $ne: null } } },
      { $sort: { collect_date: -1, _id: -1 } },
      { $limit: 1 },
      { $project: { scheme_id: 1, collect_date: 1, new_balance: '$balance_snapshot.new_balance' } },
    ],
    as: 'entry',
  },
})

const toRow = (customerId, entry) => ({
  _id: { customer_id: customerId, scheme_id: entry.scheme_id },
  new_balance: entry.new_balance,
  last_date: entry.collect_date,
})

// Latest balance for each enrolled scheme, and for a customer with no enrolment the latest one of any scheme.
// Rows come newest first.
export async function latestBalances(customerIds) {
  if (customerIds.length === 0) return []
  const [enrolled, unenrolled] = await Promise.all([
    CustomerScheme.aggregate([
      { $match: { customer_id: { $in: customerIds } } },
      newestEntry({ localField: 'customer_id', let: { scheme: '$scheme_id' } }, { $expr: { $eq: ['$scheme_id', '$$scheme'] } }),
      { $unwind: '$entry' },
    ]),
    Customer.aggregate([
      { $match: { _id: { $in: customerIds } } },
      { $lookup: { from: CustomerScheme.collection.name, localField: '_id', foreignField: 'customer_id', as: 'enrolments' } },
      { $match: { enrolments: { $size: 0 } } },
      newestEntry(),
      { $unwind: '$entry' },
    ]),
  ])
  return [
    ...enrolled.map((r) => toRow(r.customer_id, r.entry)),
    ...unenrolled.map((r) => toRow(r._id, r.entry)),
  ].sort((a, b) => b.last_date - a.last_date)
}
