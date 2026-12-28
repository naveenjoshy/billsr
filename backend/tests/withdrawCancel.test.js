import { jest, describe, it, expect, afterEach } from '@jest/globals'
import mongoose from 'mongoose'
import { withdrawCancellationRequest } from '../controllers/agent.cancellation.controller.js'
import { Agent } from '../models/Agent.js'
import { Transaction } from '../models/Transaction.js'
import { AuditLog } from '../models/AuditLog.js'

const res = () => {
  const r = {}
  r.status = jest.fn(() => r)
  r.json = jest.fn(() => r)
  return r
}

describe('withdrawCancellationRequest', () => {
  afterEach(() => jest.restoreAllMocks())

  it('does not reopen an entry the bank already decided', async () => {
    // The status change runs in a transaction; this stub stands in for the session so no database is needed.
    jest.spyOn(mongoose, 'startSession').mockResolvedValue({
      startTransaction() {},
      async commitTransaction() {},
      async abortTransaction() {},
      inTransaction: () => false,
      async endSession() {},
    })
    const agentId = new mongoose.Types.ObjectId()
    const txId = new mongoose.Types.ObjectId()
    jest.spyOn(Agent, 'findOne').mockResolvedValue({ _id: agentId, bank_id: new mongoose.Types.ObjectId() })
    jest.spyOn(Transaction, 'findOne').mockResolvedValue({
      _id: txId,
      transaction_status: 'P',
      cancellation_info: { cancellation_reason: 'typo' },
    })
    // The bank approved (status C) between our read and our write, so the conditional update matches nothing.
    const update = jest.spyOn(Transaction, 'findOneAndUpdate').mockResolvedValue(null)
    const audit = jest.spyOn(AuditLog, 'create').mockResolvedValue({})
    const response = res()

    await withdrawCancellationRequest({ params: { id: String(txId) }, auth: { sub: 'u1' } }, response)

    expect(update).toHaveBeenCalledWith(
      { _id: txId, transaction_status: 'P' },
      expect.anything(),
      expect.anything(),
    )
    expect(response.status).toHaveBeenCalledWith(409)
    expect(audit).not.toHaveBeenCalled()
  })
})
