import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals'
import mongoose from 'mongoose'
import { DAY_MS, netCashByAgent } from '../controllers/bank.common.js'
import { dropLegacyClientTxIndex, Transaction } from '../models/Transaction.js'
import { TxLock } from '../models/TxLock.js'
import { withTxLock } from '../utils/txLock.js'
import { startReplSet, stopReplSet } from './mongoReplSet.js'

let replSet
beforeAll(async () => {
  replSet = await startReplSet()
}, 120000)
afterAll(async () => {
  await stopReplSet(replSet)
})

describe('against a real MongoDB replica set', () => {
  it('nets all cash not handed over, however old, skipping cancelled, handed-over and transfer rows', async () => {
    const bankId = new mongoose.Types.ObjectId()
    const a1 = new mongoose.Types.ObjectId()
    const a2 = new mongoose.Types.ObjectId()
    const now = Date.now()
    const base = { bank_id: bankId, transaction_status: 'A', handover_status: 'pending', transact_mode: 'C' }
    await Transaction.collection.insertMany([
      { ...base, agent_id: a1, transact_type: 'D', transact_amt: mongoose.Types.Decimal128.fromString('100'), collect_date: new Date(now - 3600e3) },
      { ...base, agent_id: a1, transact_type: 'W', transact_amt: 30, collect_date: new Date(now - 2 * 3600e3) },
      { ...base, agent_id: a1, transact_type: 'D', transact_amt: 500, collect_date: new Date(now - 3 * DAY_MS) },
      { ...base, agent_id: a1, transact_type: 'D', transact_amt: 900, collect_date: new Date(now - 600e3), transaction_status: 'C' },
      { ...base, agent_id: a1, transact_type: 'D', transact_amt: 900, collect_date: new Date(now - 600e3), handover_status: 'handed_over' },
      { ...base, agent_id: a1, transact_type: 'D', transact_amt: 900, collect_date: new Date(now - 600e3), transact_mode: 'T' },
      { ...base, agent_id: a2, transact_type: 'D', transact_amt: 50, collect_date: new Date(now - 2 * DAY_MS) },
    ].map((row, i) => ({ ...row, receipt_no: `TEST-${bankId}-${i}` })))

    const net = await netCashByAgent(bankId, [
      { _id: a1, cash_holding_days: 1 },
      { _id: a2, cash_holding_days: 3 },
    ])

    expect(net.get(String(a1)).rawHeld).toBe(570)
    expect(net.get(String(a1)).oldestMs).toBe(now - 3 * DAY_MS)
    expect(net.get(String(a2)).rawHeld).toBe(50)
    expect(net.get(String(a2)).oldestMs).toBe(now - 2 * DAY_MS)
    await Transaction.deleteMany({ bank_id: bankId })
  }, 60000)

  it('allows many entries without a phone-side id, but never the same id twice', async () => {
    // The old index is put back first, as on a database that already has it.
    await Transaction.collection.createIndex({ agent_id: 1, client_tx_id: 1 }, { unique: true, sparse: true })
    await dropLegacyClientTxIndex()
    const agent_id = new mongoose.Types.ObjectId()
    const bank_id = new mongoose.Types.ObjectId()
    const add = (receipt_no, extra) => Transaction.collection.insertOne({ agent_id, bank_id, receipt_no, ...extra })
    await add('N1')
    await add('N2')
    await add('N3', { client_tx_id: 'phone-1' })
    await expect(add('N4', { client_tx_id: 'phone-1' })).rejects.toMatchObject({ code: 11000 })
  })

  it('writes nothing when another process took the lease before the transaction started', async () => {
    const key = 'lease_fence_test'
    const realFindOneAndUpdate = TxLock.findOneAndUpdate.bind(TxLock)
    // Right after we acquire the lease, another process takes it over.
    jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async (...args) => {
      const doc = await realFindOneAndUpdate(...args)
      await TxLock.collection.updateOne({ _id: key }, { $set: { owner: 'other-process', expires_at: new Date(Date.now() + 60e3) } })
      return doc
    })
    const callback = jest.fn(async () => 'written')

    try {
      await expect(withTxLock(key, callback)).rejects.toThrow(/lock was lost/)
      expect(callback).not.toHaveBeenCalled()
    } finally {
      jest.restoreAllMocks()
      await TxLock.deleteMany({ _id: key })
    }
  }, 60000)
})
