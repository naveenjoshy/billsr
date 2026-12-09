import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { cancelTransaction } from '../controllers/bank.transactions.controller.js'
import { requestTransactionCancellation } from '../controllers/agent.cancellation.controller.js'
import { confirmHandover } from '../controllers/agent.handover.controller.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Transaction } from '../models/Transaction.js'
import { TxLock } from '../models/TxLock.js'
import { stubDistributedTxLock, restoreDistributedTxLock } from './distributedLockStub.js'
import { createMockRes, chain } from './helpers.js'



// Another process holds the lock: every attempt hits a duplicate key, and the clock passes the wait limit at once.
function holdLockBusy() {
  jest.spyOn(TxLock, 'findOneAndUpdate').mockRejectedValue(Object.assign(new Error('duplicate key'), { code: 11000 }))
  // Each clock read moves on by a minute, so the lock wait always ends.
  let clock = 0
  jest.spyOn(Date, 'now').mockImplementation(() => (clock += 60_000))
}

describe('busy customer or handover lock answers 503, not 500', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())

  it('agent confirming a handover gets 503 while the lock is busy', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({ _id: new mongoose.Types.ObjectId(), bank_id: new mongoose.Types.ObjectId() }))
    holdLockBusy()

    const res = createMockRes()
    await confirmHandover({ auth: { sub: 'agent-user' }, body: { fromDate: '2026-01-01', toDate: '2026-01-02' } }, res)

    assert.equal(res.statusCode, 503)
    assert.match(res.body.message, /Please try again/)
  })

  it('agent requesting a cancellation gets 503 while the lock is busy', async () => {
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({ _id: new mongoose.Types.ObjectId(), bank_id: new mongoose.Types.ObjectId() }))
    holdLockBusy()

    const res = createMockRes()
    await requestTransactionCancellation(
      { auth: { sub: 'agent-user' }, params: { id: new mongoose.Types.ObjectId().toString() }, body: { reason: 'Wrong amount' } },
      res,
    )

    assert.equal(res.statusCode, 503)
  })

  it('bank cancelling a transaction gets 503 while the customer lock is busy', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain({ _id: new mongoose.Types.ObjectId(), user_id: userId }))
    jest.spyOn(Transaction, 'findOne').mockImplementation(() => chain({ customer_id: new mongoose.Types.ObjectId(), scheme_id: new mongoose.Types.ObjectId() }))
    holdLockBusy()

    const res = createMockRes()
    await cancelTransaction({ auth: { sub: userId }, params: { id: new mongoose.Types.ObjectId().toString() }, body: {} }, res)

    assert.equal(res.statusCode, 503)
  })
})
