import { describe, it, beforeAll, afterAll, expect } from '@jest/globals'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { EFF_STATUS } from '../controllers/bank.customer.directory.controller.js'
import { effectiveStatus } from '../controllers/bank.common.js'

// The JavaScript rule and the database expression must give the same status for every shape of old record.
let replSet
beforeAll(async () => { replSet = await startReplSet() }, 120000)
afterAll(async () => { await stopReplSet(replSet) })

describe('effective customer status', () => {
  it('the directory expression matches effectiveStatus for every record shape', async () => {
    const shapes = [
      { status: 'A' },
      { status: 'P', is_approved: true },
      { status: 'R', is_approved: true },
      { status: 'I', is_approved: false },
      { is_approved: true },
      { is_approved: false },
      {},
    ]
    const col = mongoose.connection.collection('parity_customers')
    await col.insertMany(shapes.map((doc) => ({ ...doc })))
    const rows = await col.aggregate([{ $project: { _id: 0, s: EFF_STATUS } }]).toArray()
    const fromDb = rows.map((r) => r.s)
    const fromJs = shapes.map((doc) => effectiveStatus(doc))
    expect(fromDb).toEqual(fromJs)
    await col.drop()
  })
})
