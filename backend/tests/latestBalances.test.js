import { describe, it, beforeAll, afterAll, expect } from '@jest/globals'
import mongoose from 'mongoose'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Customer } from '../models/Customer.js'
import { Transaction } from '../models/Transaction.js'
import { latestBalances } from '../utils/latestBalances.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

const id = () => new mongoose.Types.ObjectId()

describe('latestBalances', () => {
  let replSet
  beforeAll(async () => {
    replSet = await startReplSet()
  }, 60000)
  afterAll(() => stopReplSet(replSet))

  it('takes the newest live entry per enrolled scheme, or per customer without enrolment', async () => {
    const [enrolled, plain, first, second] = [id(), id(), id(), id()]
    // Written straight to the collections: only the fields the lookup reads matter here.
    await Customer.collection.insertMany([{ _id: enrolled }, { _id: plain }])
    await CustomerScheme.collection.insertMany([{ customer_id: enrolled, scheme_id: first }, { customer_id: enrolled, scheme_id: second }])
    const entry = (customer_id, scheme_id, day, new_balance, transaction_status = 'A') => ({
      receipt_no: `${id()}`, bank_id: id(), customer_id, scheme_id, transaction_status,
      collect_date: new Date(`2026-12-${day}T06:00:00Z`), balance_snapshot: { new_balance },
    })
    await Transaction.collection.insertMany([
      entry(enrolled, first, '01', 100), entry(enrolled, first, '02', 200), entry(enrolled, first, '03', 999, 'C'),
      entry(enrolled, second, '05', 50),
      entry(plain, first, '01', 10), entry(plain, second, '04', 40),
    ])

    const rows = await latestBalances([enrolled, plain])

    expect(rows.map((r) => [String(r._id.customer_id), String(r._id.scheme_id), r.new_balance])).toEqual([
      [String(enrolled), String(second), 50],
      [String(plain), String(second), 40],
      [String(enrolled), String(first), 200],
    ])
  })
})
