import { jest } from '@jest/globals'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { createAgentTransaction } from '../controllers/agent.transactions.controller.js'
import { requestTransactionCancellation } from '../controllers/agent.cancellation.controller.js'
import { confirmHandover } from '../controllers/agent.handover.controller.js'
import { summarizeHandoverTransactions } from '../utils/handoverTotals.js'
import {
  cancelTransaction,
} from '../controllers/bank.transactions.controller.js'
import { istDayEnd, istDayKey } from '../utils/istDay.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Handover } from '../models/Handover.js'
import { Scheme } from '../models/Scheme.js'
import { ReceiptCounter } from '../models/ReceiptCounter.js'
import { Transaction } from '../models/Transaction.js'
import { User } from '../models/User.js'
import { TxLock } from '../models/TxLock.js'

import { stubDistributedTxLock as stubSharedLock, restoreDistributedTxLock } from './distributedLockStub.js'
import { chain, createMockRes } from './helpers.js'

function stubDistributedTxLock() {
  stubSharedLock()
  // The fresh agent read inside the handover lock returns whatever this test set up for Agent.findOne.
  jest.spyOn(Agent, 'findById').mockImplementation((id) => ({ select: () => ({ lean: () => Agent.findOne({ _id: id }) }) }))
}


function makeChainableQuery(result) {
  const query = {
    sort() { return query },
    select() { return query },
    populate() { return query },
    session() { return query },
    lean: async () => result,
  }
  return query
}

function streamingFind(rows) {
  const query = {
    sort() { return query },
    select() { return query },
    session() { return query },
    lean() {
      return { cursor: () => (async function* () { yield* rows })() }
    },
  }
  return query
}

describe('summarizeHandoverTransactions', () => {
  it('computes collected, payouts, cashInHand, and sorted dailyBreakdown', () => {
    const rows = [
      { transact_type: 'D', transact_mode: 'C', transact_amt: 500, collect_date: new Date('2026-01-02T10:00:00') },
      { transact_type: 'D', transact_mode: 'T', transact_amt: 200, collect_date: new Date('2026-01-02T11:00:00') },
      { transact_type: 'W', transact_mode: 'C', transact_amt: 150, collect_date: new Date('2026-01-01T09:00:00') },
      { transact_type: 'D', transact_mode: 'C', transact_amt: 300, collect_date: new Date('2026-01-01T08:00:00') },
      { transact_type: 'W', transact_mode: 'T', transact_amt: 100, collect_date: new Date('2026-01-01T12:00:00') },
    ]

    const summary = summarizeHandoverTransactions(rows)

    assert.equal(summary.transactionCount, 5)
    assert.deepEqual(summary.collected, { cash: 800, transfer: 200, total: 1000 })
    assert.deepEqual(summary.payouts, { cash: 150, transfer: 100, total: 250 })
    assert.equal(summary.cashInHand, 650)
    assert.deepEqual(summary.dailyBreakdown, [
      { date: '2026-01-01', collectedCash: 300, payoutCash: 150, cashInHand: 150 },
      { date: '2026-01-02', collectedCash: 500, payoutCash: 0, cashInHand: 500 },
    ])
  })

  it('floors cashInHand at zero when cash payouts exceed cash collected', () => {
    const rows = [
      { transact_type: 'D', transact_mode: 'C', transact_amt: 100, collect_date: new Date('2026-01-01T08:00:00') },
      { transact_type: 'W', transact_mode: 'C', transact_amt: 250, collect_date: new Date('2026-01-01T09:00:00') },
    ]

    const summary = summarizeHandoverTransactions(rows)
    assert.equal(summary.cashInHand, 0)
  })
})

describe('createAgentTransaction withdrawal limit check', () => {
  beforeEach(() => {
    stubDistributedTxLock()
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))
  })
  afterEach(() => {
    restoreDistributedTxLock()
    jest.restoreAllMocks()
  })

  const ids = {
    userId: new mongoose.Types.ObjectId().toString(),
    agentId: new mongoose.Types.ObjectId(),
    bankId: new mongoose.Types.ObjectId(),
    customerId: new mongoose.Types.ObjectId().toString(),
    schemeId: new mongoose.Types.ObjectId().toString(),
  }

  function stubActiveContext({ permittedOperation = 'B', lastBalance = 500, lastCollectDate } = {}) {
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({
      _id: ids.agentId,
      bank_id: ids.bankId,
      user_id: ids.userId,
      receipt_code: 'ABC',
    }))
    jest.spyOn(ReceiptCounter, 'exists').mockReturnValue({ session: async () => ({ _id: 'receipt' }) })
    jest.spyOn(ReceiptCounter, 'findOneAndUpdate').mockImplementation(() => makeChainableQuery({ seq: 1 }))
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => ({
      _id: ids.customerId,
      name: 'Test Customer',
      status: 'A',
      is_approved: true,
    }))
    jest.spyOn(CustomerScheme, 'updateOne').mockResolvedValue({ matchedCount: 1 })
    jest.spyOn(CustomerScheme, 'find').mockImplementation(() =>
      makeChainableQuery([
        {
          scheme_id: { _id: ids.schemeId, scheme_name: 'Daily', permitted_operation: permittedOperation },
          scheme_opening_amount: 0,
        },
      ]))
    const scheme = { _id: ids.schemeId, scheme_name: 'Daily', status: 'A', permitted_operation: permittedOperation, receipt_config: null }
    jest.spyOn(Scheme, 'findOne').mockImplementation(() => makeChainableQuery(scheme))
    jest.spyOn(Scheme, 'findById').mockImplementation(() => makeChainableQuery(scheme))
    jest.spyOn(Customer, 'findById').mockImplementation(() => makeChainableQuery({ _id: ids.customerId, name: 'Test Customer', status: 'A' }))
    jest.spyOn(Transaction, 'findOne').mockImplementation(() =>
      makeChainableQuery(
        lastBalance == null ? null : { balance_snapshot: { new_balance: lastBalance }, collect_date: lastCollectDate },
      ))
  }

  it('rejects a withdrawal that exceeds the available ledger balance', async () => {
    stubActiveContext({ lastBalance: 500 })
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async () => {
      throw new Error('Transaction.create should not be called')
    })

    const req = {
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 500.01, type: 'W', mode: 'C' },
    }
    const res = createMockRes()

    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /exceeds available ledger balance/i)
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('rejects a withdrawal on a deposit-only scheme', async () => {
    stubActiveContext({ permittedOperation: 'S', lastBalance: 1000 })
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async () => {
      throw new Error('Transaction.create should not be called')
    })

    const req = {
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 100, type: 'W', mode: 'C' },
    }
    const res = createMockRes()

    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /Withdrawals are not permitted/i)
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('allows a withdrawal within balance and records the reduced balance', async () => {
    stubActiveContext({ lastBalance: 500 })
    const txId = new mongoose.Types.ObjectId()
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async ([payload]) => [{
      _id: txId,
      ...payload,
    }])
    jest.spyOn(Transaction, 'findById').mockImplementation(() =>
      makeChainableQuery({
        _id: txId,
        receipt_no: 'REC-2026-ABCD1234',
        customer_id: { name: 'Test Customer', shop_name: '', phone: '' },
        scheme_id: { scheme_name: 'Daily', receipt_config: null },
        transact_amt: 200,
        transact_type: 'W',
        transact_mode: 'C',
        transaction_status: 'A',
        collect_date: new Date(),
      }))

    const req = {
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 200, type: 'W', mode: 'C' },
    }
    const res = createMockRes()

    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 201)
    assert.equal(createMock.mock.calls.length, 1)
    const createdPayload = createMock.mock.calls[0][0][0]
    // The posting's audit row is written in the same transaction, with the receipt number.
    assert.equal(AuditLog.create.mock.calls.length, 1)
    const [[auditRow]] = AuditLog.create.mock.calls
    assert.equal(auditRow[0].collection_name, 'transactions')
    assert.equal(auditRow[0].new_value.receipt_no, createdPayload.receipt_no)
    assert.deepEqual(createdPayload.balance_snapshot, { opening_bal: 500, new_balance: 300 })
    assert.equal(res.body.transaction.newBalance, 300)
  })

  it('rejects future transaction dates and backdates older than 7 days', async () => {
    stubActiveContext({ lastBalance: 500 })
    // This bank was never blocked.
    jest.spyOn(Bank, 'findById').mockImplementation(() => ({ select: () => ({ lean: async () => ({}) }) }))

    const futureReq = {
      auth: { sub: ids.userId },
      body: {
        customerId: ids.customerId,
        schemeId: ids.schemeId,
        amount: 100,
        type: 'D',
        mode: 'C',
        transactTime: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      },
    }
    const futureRes = createMockRes()
    await createAgentTransaction(futureReq, futureRes)
    assert.equal(futureRes.statusCode, 400)
    assert.match(futureRes.body.message, /future/i)

    const tooOldReq = {
      auth: { sub: ids.userId },
      body: {
        customerId: ids.customerId,
        schemeId: ids.schemeId,
        amount: 100,
        type: 'D',
        mode: 'C',
        transactTime: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000).toISOString(),
      },
    }
    const tooOldRes = createMockRes()
    await createAgentTransaction(tooOldReq, tooOldRes)
    assert.equal(tooOldRes.statusCode, 400)
    assert.match(tooOldRes.body.message, /7 days/i)
  })

  it('allows a backdated transaction from six days ago', async () => {
    stubActiveContext({ lastBalance: 500 })
    const txId = new mongoose.Types.ObjectId()
    const backdated = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async ([payload]) => [{
      _id: txId,
      ...payload,
    }])
    jest.spyOn(Transaction, 'findById').mockImplementation(() =>
      makeChainableQuery({
        _id: txId,
        receipt_no: 'REC-2026-ABCD1234',
        customer_id: { name: 'Test Customer', shop_name: '', phone: '' },
        scheme_id: { scheme_name: 'Daily', receipt_config: null },
        transact_amt: 100,
        transact_type: 'D',
        transact_mode: 'C',
        transaction_status: 'A',
        collect_date: backdated,
      }))

    const req = {
      auth: { sub: ids.userId },
      body: {
        customerId: ids.customerId,
        schemeId: ids.schemeId,
        amount: 100,
        type: 'D',
        mode: 'C',
        transactTime: backdated.toISOString(),
      },
    }
    const res = createMockRes()
    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 201)
    assert.equal(createMock.mock.calls.length, 1)
    assert.equal(createMock.mock.calls[0][0][0].collect_date.getTime(), backdated.getTime())
  })

  it('rejects a backdated entry older than the latest entry so the running balance stays correct', async () => {
    const latestAt = new Date(Date.now() - 60 * 60 * 1000)
    stubActiveContext({ lastBalance: 500, lastCollectDate: latestAt })
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async () => {
      throw new Error('Transaction.create should not be called')
    })

    const req = {
      auth: { sub: ids.userId },
      body: {
        customerId: ids.customerId,
        schemeId: ids.schemeId,
        amount: 100,
        type: 'D',
        mode: 'C',
        transactTime: new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString(),
      },
    }
    const res = createMockRes()
    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /earlier than the latest entry/i)
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('refuses to post for an agent with no receipt code, without writing a transaction', async () => {
    stubActiveContext({ lastBalance: 500 })
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({ _id: ids.agentId, bank_id: ids.bankId, user_id: ids.userId }))
    const createMock = jest.spyOn(Transaction, 'create')

    const req = {
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 200, type: 'D', mode: 'C' },
    }
    await assert.rejects(createAgentTransaction(req, createMockRes()), /has no receipt code/)
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('refuses a post when the scheme was deleted before the entry got its lock, without writing a transaction', async () => {
    stubActiveContext({ lastBalance: 500 })
    jest.spyOn(Scheme, 'findById').mockImplementation(() => makeChainableQuery(null))
    const createMock = jest.spyOn(Transaction, 'create')

    const req = {
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 200, type: 'D', mode: 'C' },
    }
    const res = createMockRes()
    await createAgentTransaction(req, res)
    assert.equal(res.statusCode, 400)
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('returns existing transaction idempotently when clientTxId was already recorded', async () => {
    stubActiveContext({ lastBalance: 500 })
    const existingId = new mongoose.Types.ObjectId()
    jest.spyOn(Transaction, 'findOne').mockImplementation((query) => {
      if (query?.client_tx_id === 'offline-tx-123') {
        return makeChainableQuery({
          _id: existingId,
          receipt_no: 'REC-2026-IDEM0001',
          client_tx_id: 'offline-tx-123',
          customer_id: { _id: ids.customerId, name: 'Test Customer', shop_name: '', account_no: 'ACC-1', phone: '' },
          scheme_id: { scheme_name: 'Daily', receipt_config: null },
          transact_amt: 200,
          transact_type: 'D',
          transact_mode: 'C',
          transaction_status: 'A',
          balance_snapshot: { opening_bal: 300, new_balance: 500 },
          collect_date: new Date(),
        })
      }
      return makeChainableQuery(null)
    })
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async () => {
      throw new Error('Transaction.create should not be called on idempotent replay')
    })
    const counterMock = jest.spyOn(ReceiptCounter, 'exists').mockReturnValue({ session: async () => ({ _id: 'receipt' }) })
    jest.spyOn(ReceiptCounter, 'findOneAndUpdate')

    const req = {
      auth: { sub: ids.userId },
      body: {
        customerId: ids.customerId,
        schemeId: ids.schemeId,
        amount: 200,
        type: 'D',
        mode: 'C',
        clientTxId: 'offline-tx-123',
      },
    }
    const res = createMockRes()
    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.idempotent, true)
    assert.equal(res.body.transaction.receiptNo, 'REC-2026-IDEM0001')
    assert.equal(res.body.transaction.newBalance, 500)
    assert.equal(counterMock.mock.calls.length, 0, 'a replayed post must not use up a receipt number')
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('returns agent phone, bank phone and the customer monthly target with the transaction', async () => {
    stubActiveContext({ lastBalance: 500 })
    jest.spyOn(Transaction, 'findOne').mockImplementation((query) => {
      if (query?.client_tx_id === 'offline-tx-phones') {
        return makeChainableQuery({
          _id: new mongoose.Types.ObjectId(),
          receipt_no: 'REC-2026-PHONE0001',
          client_tx_id: 'offline-tx-phones',
          customer_id: { _id: ids.customerId, name: 'Test Customer', shop_name: '', account_no: 'ACC-1', phone: '' },
          scheme_id: { _id: ids.schemeId, scheme_name: 'Daily', receipt_config: null, default_monthly_target: 15000 },
          agent_id: { phone_no: '+91 98765 43210' },
          bank_id: { phone: '+91 80000 12345' },
          transact_amt: 200,
          transact_type: 'D',
          transact_mode: 'C',
          transaction_status: 'A',
          balance_snapshot: { opening_bal: 300, new_balance: 500 },
          collect_date: new Date(),
        })
      }
      return makeChainableQuery(null)
    })
    jest.spyOn(CustomerScheme, 'findOne').mockImplementation(() => makeChainableQuery({ monthly_target: 12000 }))

    const res = createMockRes()
    await createAgentTransaction({
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 200, type: 'D', mode: 'C', clientTxId: 'offline-tx-phones' },
    }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.transaction.agentPhone, '+91 98765 43210')
    assert.equal(res.body.transaction.bankPhone, '+91 80000 12345')
    assert.equal(res.body.transaction.monthlyTarget, 12000)
  })

  it('still records the response when the monthly target lookup fails', async () => {
    stubActiveContext({ lastBalance: 500 })
    jest.spyOn(Transaction, 'findOne').mockImplementation((query) => {
      if (query?.client_tx_id === 'offline-tx-lookup-fail') {
        return makeChainableQuery({
          _id: new mongoose.Types.ObjectId(),
          receipt_no: 'REC-2026-LOOKUP0001',
          client_tx_id: 'offline-tx-lookup-fail',
          customer_id: { _id: ids.customerId, name: 'Test Customer', shop_name: '', account_no: 'ACC-1', phone: '' },
          scheme_id: { _id: ids.schemeId, scheme_name: 'Daily', receipt_config: null, default_monthly_target: 15000 },
          transact_amt: 200,
          transact_type: 'D',
          transact_mode: 'C',
          transaction_status: 'A',
          balance_snapshot: { opening_bal: 300, new_balance: 500 },
          collect_date: new Date(),
        })
      }
      return makeChainableQuery(null)
    })
    jest.spyOn(CustomerScheme, 'findOne').mockImplementation(() => {
      throw new Error('database read failed')
    })
    const logSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    const res = createMockRes()
    await createAgentTransaction({
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 200, type: 'D', mode: 'C', clientTxId: 'offline-tx-lookup-fail' },
    }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.transaction.receiptNo, 'REC-2026-LOOKUP0001')
    assert.equal(res.body.transaction.monthlyTarget, null)
    assert.equal(logSpy.mock.calls.length, 1)
    assert.equal(logSpy.mock.calls[0][0], 'Monthly target lookup failed:')
  })

  it('answers a repeat that waited for the lock with the saved balances, even when the money is now gone', async () => {
    // The whole 500 was withdrawn by the first copy, so judging the repeat against the balance would refuse it.
    stubActiveContext({ lastBalance: 0 })
    const saved = {
      _id: new mongoose.Types.ObjectId(),
      receipt_no: 'REC-2026-RACE0001',
      client_tx_id: 'race-1',
      customer_id: ids.customerId,
      transact_amt: 500,
      transact_type: 'W',
      transact_mode: 'C',
      transaction_status: 'A',
      balance_snapshot: { opening_bal: 500, new_balance: 0 },
      collect_date: new Date(),
    }
    let lookups = 0
    // Not there yet when the request arrives; saved by the time it holds the lock.
    jest.spyOn(Transaction, 'findOne').mockImplementation((query) =>
      makeChainableQuery(query?.client_tx_id && lookups++ > 0 ? saved : null))
    jest.spyOn(Transaction, 'findById').mockImplementation(() => makeChainableQuery(saved))
    const createMock = jest.spyOn(Transaction, 'create')

    const res = createMockRes()
    await createAgentTransaction({
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 500, type: 'W', mode: 'C', clientTxId: 'race-1' },
    }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.idempotent, true)
    assert.equal(res.body.transaction.openingBalance, 500)
    assert.equal(res.body.transaction.newBalance, 0)
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('returns a saved offline entry as a replay even when its date is now too old to accept', async () => {
    // A phone retries an entry saved two days ago. Without the replay check first, the backdate rule rejects it.
    stubActiveContext({ lastBalance: 500 })
    jest.spyOn(Transaction, 'findOne').mockImplementation((query) => {
      if (query?.client_tx_id === 'offline-old-1') {
        return makeChainableQuery({
          _id: new mongoose.Types.ObjectId(),
          receipt_no: 'REC-2026-OLD00001',
          client_tx_id: 'offline-old-1',
          customer_id: { _id: ids.customerId, name: 'Test Customer', shop_name: '', account_no: 'ACC-1', phone: '' },
          scheme_id: { scheme_name: 'Daily', receipt_config: null },
          transact_amt: 200,
          transact_type: 'D',
          transact_mode: 'C',
          transaction_status: 'A',
          balance_snapshot: { opening_bal: 300, new_balance: 500 },
          collect_date: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        })
      }
      return makeChainableQuery(null)
    })
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async () => {
      throw new Error('Transaction.create should not be called on a retry')
    })

    const res = createMockRes()
    await createAgentTransaction({
      auth: { sub: ids.userId },
      body: {
        customerId: ids.customerId,
        schemeId: ids.schemeId,
        amount: 200,
        type: 'D',
        mode: 'C',
        clientTxId: 'offline-old-1',
        transactTime: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
    }, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.idempotent, true)
    assert.equal(res.body.transaction.receiptNo, 'REC-2026-OLD00001')
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('rejects a reused clientTxId that was recorded with a different amount', async () => {
    stubActiveContext({ lastBalance: 500 })
    jest.spyOn(Transaction, 'findOne').mockImplementation((query) =>
      makeChainableQuery(query?.client_tx_id === 'offline-tx-456'
        ? {
          _id: new mongoose.Types.ObjectId(),
          customer_id: { _id: ids.customerId },
          transact_amt: 200,
          transact_type: 'D',
        }
        : null))
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async () => {
      throw new Error('Transaction.create should not be called on a conflicting replay')
    })

    const res = createMockRes()
    await createAgentTransaction({
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 300, type: 'D', mode: 'C', clientTxId: 'offline-tx-456' },
    }, res)

    assert.equal(res.statusCode, 409)
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('rejects a client id that another request committed while this one waited for the lock', async () => {
    stubActiveContext({ lastBalance: 500 })
    let clientLookups = 0
    jest.spyOn(Transaction, 'findOne').mockImplementation((query) => {
      if (!query?.client_tx_id) return makeChainableQuery(null)
      clientLookups += 1
      // First lookup (before the lock) finds nothing; the lookup inside the lock finds the other request's row.
      return makeChainableQuery(clientLookups === 1 ? null : {
        _id: new mongoose.Types.ObjectId(),
        customer_id: ids.customerId,
        transact_amt: 200,
        transact_type: 'D',
      })
    })
    const createMock = jest.spyOn(Transaction, 'create')

    const res = createMockRes()
    await createAgentTransaction({
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 300, type: 'D', mode: 'C', clientTxId: 'offline-tx-789' },
    }, res)

    assert.equal(res.statusCode, 409)
    assert.equal(createMock.mock.calls.length, 0)
    assert.equal(res.body.transaction, undefined)
  })

  it('re-reads the agent handover date under the handover lock before accepting a backdated entry', async () => {
    // The agent document read before the lock is stale: a handover confirmed meanwhile must still block the entry.
    const handoverConfirmedAt = new Date(Date.now() - 60 * 1000)
    const entryTime = new Date(Date.now() - 5 * 60 * 1000)
    stubActiveContext({ lastBalance: 500 })
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({ _id: ids.agentId, bank_id: ids.bankId, receipt_code: 'ABC' }))
    jest.spyOn(Agent, 'findById').mockImplementation(() => ({
      select: () => ({ lean: async () => ({ last_handover_date: new Date(new Date().setHours(23, 59, 59, 999)) }) }),
    }))
    jest.spyOn(Handover, 'findOne').mockImplementation(() => makeChainableQuery({ confirmed_at: handoverConfirmedAt }))
    const createMock = jest.spyOn(Transaction, 'create')
    const req = {
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 100, type: 'D', mode: 'C', transactTime: entryTime.toISOString() },
    }
    const res = createMockRes()

    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /confirmed handover/)
    assert.equal(createMock.mock.calls.length, 0)
  })

  it('allows a live transaction later today even when a handover for today set last_handover_date to end of day', async () => {
    const endOfToday = new Date()
    endOfToday.setHours(23, 59, 59, 999)
    const earlierToday = new Date(Date.now() - 10 * 60 * 1000)

    stubActiveContext({ lastBalance: 500 })
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({
      _id: ids.agentId,
      bank_id: ids.bankId,
      receipt_code: 'ABC',
      last_handover_date: endOfToday,
    }))
    jest.spyOn(Handover, 'findOne').mockImplementation(() =>
      makeChainableQuery({ confirmed_at: earlierToday }))
    const txId = new mongoose.Types.ObjectId()
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async ([payload]) => [{
      _id: txId,
      ...payload,
    }])
    jest.spyOn(Transaction, 'findById').mockImplementation(() =>
      makeChainableQuery({
        _id: txId,
        receipt_no: 'REC-2026-TODAY001',
        customer_id: { name: 'Test Customer', shop_name: '', phone: '' },
        scheme_id: { scheme_name: 'Daily', receipt_config: null },
        transact_amt: 500,
        transact_type: 'D',
        transact_mode: 'C',
        transaction_status: 'A',
        collect_date: new Date(),
      }))

    const req = {
      auth: { sub: ids.userId },
      body: {
        customerId: ids.customerId,
        schemeId: ids.schemeId,
        amount: 500,
        type: 'D',
        mode: 'C',
        transactTime: new Date().toISOString(),
      },
    }
    const res = createMockRes()
    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 201)
    assert.equal(createMock.mock.calls.length, 1)
  })

  it('accepts cash collected after a handover confirm when it uploads the next day', async () => {
    const dayEnd = istDayEnd(istDayKey(Date.now() - 24 * 60 * 60 * 1000))
    const hoursBefore = (h) => new Date(dayEnd.getTime() - h * 60 * 60 * 1000)
    stubActiveContext({ lastBalance: 500 })
    const agent = { _id: ids.agentId, bank_id: ids.bankId, receipt_code: 'ABC', last_handover_date: dayEnd }
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => agent)
    jest.spyOn(Agent, 'findById').mockImplementation(() => makeChainableQuery(agent))
    jest.spyOn(Handover, 'findOne').mockImplementation(() => makeChainableQuery({ confirmed_at: hoursBefore(6) }))
    const createMock = jest.spyOn(Transaction, 'create').mockImplementation(async () => { throw new Error('saved') })
    const req = {
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 100, type: 'D', mode: 'C', transactTime: hoursBefore(5).toISOString() },
    }

    await assert.rejects(createAgentTransaction(req, createMockRes()), /saved/)
    assert.equal(createMock.mock.calls.length, 1)
  })
})

describe('confirmHandover idempotent re-run', () => {
  beforeEach(() => {
    stubDistributedTxLock()
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))
  })
  beforeEach(() => jest.spyOn(User, 'findById').mockReturnValue(chain({ name: 'Agent', userID: 'AG1' })))
  afterEach(() => restoreDistributedTxLock())

  it('creates a new handover for un-handed-over cash even when an earlier handover overlaps the window', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const pendingAt = new Date('2026-01-05T10:00:00.000Z')
    const agentDoc = {
      _id: agentId,
      bank_id: new mongoose.Types.ObjectId(),
      user_id: userId,
      receipt_code: 'ABC',
      last_handover_date: new Date('2026-01-03T23:59:59.999Z'),
      audit_trail: {},
      $session() {},
      async save() {},
    }

    jest.spyOn(Agent, 'findOne').mockImplementation(async () => agentDoc)
    jest.spyOn(Agent, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    jest.spyOn(Handover, 'findOne').mockImplementation(() =>
      makeChainableQuery({ _id: new mongoose.Types.ObjectId(), agent_id: agentId, to_date: new Date('2026-01-04T18:29:59.999Z'), requested_to_date: new Date('2026-01-04T23:59:59.999Z'), confirmed_at: new Date('2026-01-04T20:00:00.000Z') }))
    jest.spyOn(Transaction, 'updateMany').mockImplementation(async () => ({ modifiedCount: 0 }))
    jest.spyOn(Transaction, 'find').mockImplementation((filter) =>
      makeChainableQuery(filter.transaction_status === 'P'
        ? []
        : [{ transact_type: 'D', transact_mode: 'C', transact_amt: 500, collect_date: pendingAt }]))
    const createHandoverMock = jest.spyOn(Handover, 'create').mockImplementation(async ([doc]) => [{ _id: new mongoose.Types.ObjectId(), ...doc }])

    const req = { auth: { sub: userId }, body: { fromDate: '2026-01-02', toDate: '2026-01-06' } }
    const res = createMockRes()

    await confirmHandover(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.message, 'Handover confirmed.')
    assert.equal(createHandoverMock.mock.calls.length, 1)
    assert.equal(createHandoverMock.mock.calls[0][0][0].transaction_count, 1)
  })

  it('re-runs transaction marking and updates agent pointer when partial-window handover already exists', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const handoverId = new mongoose.Types.ObjectId()
    const existingToDate = new Date('2026-01-03T18:30:00.000Z')
    const requestedToDate = new Date('2026-01-10T23:59:59.999Z')
    const confirmedAt = new Date('2026-01-10T20:00:00.000Z')

    const agentDoc = {
      _id: agentId,
      bank_id: new mongoose.Types.ObjectId(),
      user_id: userId,
      receipt_code: 'ABC',
      last_handover_date: new Date('2026-01-01T23:59:59.999Z'),
      audit_trail: {},
      $session() {},
      async save() {},
    }

    jest.spyOn(Agent, 'findOne').mockImplementation(async () => agentDoc)
    const pointer = jest.spyOn(Agent, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
    const findHandoverMock = jest.spyOn(Handover, 'findOne').mockImplementation(() =>
      makeChainableQuery({
        _id: handoverId,
        agent_id: agentId,
        to_date: existingToDate,
        requested_to_date: requestedToDate,
        confirmed_at: confirmedAt,
      }))
    const createHandoverMock = jest.spyOn(Handover, 'create').mockImplementation(async () => {
      throw new Error('Handover.create should not be called on re-run')
    })
    const updateManyMock = jest.spyOn(Transaction, 'updateMany').mockImplementation(async () => ({ modifiedCount: 2 }))
    // No un-handed-over cash after the earlier confirm, so the existing record is returned.
    jest.spyOn(Transaction, 'find').mockImplementation(() => makeChainableQuery([]))

    const req = {
      auth: { sub: userId },
      body: { fromDate: '2026-01-02', toDate: '2026-01-10' },
    }
    const res = createMockRes()

    await confirmHandover(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.message, 'Handover already confirmed.')
    assert.equal(createHandoverMock.mock.calls.length, 0)
    assert.equal(findHandoverMock.mock.calls[0][0].$or.length, 2)
    assert.equal(updateManyMock.mock.calls.length, 1)

    const [filter, update] = updateManyMock.mock.calls[0]
    assert.deepEqual(filter.agent_id, agentId)
    assert.deepEqual(filter.handover_status, { $ne: 'handed_over' })
    assert.deepEqual(filter.collect_date, { $lte: existingToDate })
    assert.deepEqual(filter.created_at, { $lte: confirmedAt })
    assert.deepEqual(update, { $set: { handover_status: 'handed_over', handover_id: handoverId } })

    assert.deepEqual(pointer.mock.calls[0][1].$max, { last_handover_date: requestedToDate })
    assert.deepEqual(res.body.lastHandoverDate, requestedToDate)
  })

  it('blocks a handover while transactions are pending cancellation from the bank', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const agentDoc = {
      _id: agentId,
      bank_id: new mongoose.Types.ObjectId(),
      user_id: userId,
      receipt_code: 'ABC',
      last_handover_date: null,
      audit_trail: {},
      $session() {},
      async save() {},
    }

    jest.spyOn(Agent, 'findOne').mockImplementation(async () => agentDoc)
    const findMock = jest.spyOn(Transaction, 'find').mockImplementation((filter) =>
      makeChainableQuery(filter.transaction_status === 'P'
        ? [{ _id: new mongoose.Types.ObjectId() }, { _id: new mongoose.Types.ObjectId() }]
        : []))
    const createHandoverMock = jest.spyOn(Handover, 'create').mockImplementation(async () => {
      throw new Error('Handover.create should not be called while cancellations are pending')
    })
    const updateManyMock = jest.spyOn(Transaction, 'updateMany').mockImplementation(async () => {
      throw new Error('Transaction.updateMany should not be called while cancellations are pending')
    })

    const req = { auth: { sub: userId }, body: { fromDate: '2026-01-02', toDate: '2026-01-06' } }
    const res = createMockRes()

    await confirmHandover(req, res)

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /pending cancellation approval from the bank/)
    assert.equal(findMock.mock.calls[0][0].transaction_status, 'P')
    assert.equal(createHandoverMock.mock.calls.length, 0)
    assert.equal(updateManyMock.mock.calls.length, 0)
  })
})

describe('cancelTransaction handover guard', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())

  it('returns 409 when cancelling a handed-over row and filters out handed_over status', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = new mongoose.Types.ObjectId()
    const txId = new mongoose.Types.ObjectId().toString()

    jest.spyOn(Bank, 'findOne').mockImplementation(() => makeChainableQuery({ _id: bankId, user_id: userId }))
    jest.spyOn(Transaction, 'findOne').mockImplementation(() =>
      makeChainableQuery({
        _id: txId,
        customer_id: new mongoose.Types.ObjectId(),
        scheme_id: new mongoose.Types.ObjectId(),
      }))
    const findOneAndUpdateMock = jest.spyOn(Transaction, 'findOneAndUpdate').mockImplementation(() =>
      makeChainableQuery(null))

    const req = {
      auth: { sub: userId },
      params: { id: txId },
      body: { reason: 'Duplicate entry' },
    }
    const res = createMockRes()

    await cancelTransaction(req, res)

    assert.equal(res.statusCode, 409)
    assert.equal(findOneAndUpdateMock.mock.calls.length, 1)
    const [filter] = findOneAndUpdateMock.mock.calls[0]
    assert.equal(filter.transaction_status, 'P')
    assert.deepEqual(filter.handover_status, { $ne: 'handed_over' })
  })

  it('recalculates opening_bal and new_balance for later rows when an earlier transaction is cancelled', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = new mongoose.Types.ObjectId()
    const customerId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()
    const t1Id = new mongoose.Types.ObjectId()
    const t2Id = new mongoose.Types.ObjectId()
    const t1Date = new Date('2026-01-01T10:00:00Z')

    jest.spyOn(Bank, 'findOne').mockImplementation(() => makeChainableQuery({ _id: bankId, user_id: userId }))
    jest.spyOn(Scheme, 'findById').mockImplementation(() => makeChainableQuery({ reset_opening_monthly: false }))
    jest.spyOn(Transaction, 'findOneAndUpdate').mockImplementation(() =>
      makeChainableQuery({
        _id: t1Id,
        receipt_no: 'REC-2026-0001',
        customer_id: { _id: customerId, name: 'Cust' },
        scheme_id: { _id: schemeId, scheme_name: 'Daily' },
        collect_date: t1Date,
        transact_type: 'D',
        transact_amt: 100,
      }))
    const laterRows = [{ _id: t2Id, transact_type: 'D', transact_amt: 50 }]
    jest.spyOn(Transaction, 'find').mockImplementation(() => streamingFind(laterRows))
    jest.spyOn(Transaction, 'findOne').mockImplementation((filter) =>
      makeChainableQuery(
        filter?._id ? { _id: t1Id, customer_id: customerId, scheme_id: schemeId } : null,
      ))
    jest.spyOn(CustomerScheme, 'findOne').mockImplementation(() =>
      makeChainableQuery({ scheme_opening_amount: 0 }))
    const bulkWriteMock = jest.spyOn(Transaction, 'bulkWrite').mockImplementation(async () => ({ modifiedCount: 1 }))
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))

    const res = createMockRes()
    await cancelTransaction(
      { auth: { sub: userId }, params: { id: t1Id.toString() }, body: { reason: 'Wrong entry' } },
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.equal(bulkWriteMock.mock.calls.length, 1)
    const ops = bulkWriteMock.mock.calls[0][0]
    assert.equal(ops.length, 1)
    assert.deepEqual(ops[0].updateOne.filter, { _id: t2Id })
    assert.deepEqual(ops[0].updateOne.update, {
      $set: { 'balance_snapshot.opening_bal': 0, 'balance_snapshot.new_balance': 50 },
    })

    // Subsequent deposit starts from T2's recalculated balance (50), not the stale pre-cancel balance (150).
    const t2UpdatedBalance = ops[0].updateOne.update.$set['balance_snapshot.new_balance']
    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({ _id: new mongoose.Types.ObjectId(), bank_id: bankId, user_id: userId, receipt_code: 'ABC' }))
    jest.spyOn(ReceiptCounter, 'exists').mockReturnValue({ session: async () => ({ _id: 'receipt' }) })
    jest.spyOn(ReceiptCounter, 'findOneAndUpdate').mockImplementation(() => makeChainableQuery({ seq: 2 }))
    jest.spyOn(Customer, 'findOne').mockImplementation(async () => ({ _id: customerId, name: 'Cust', status: 'A', is_approved: true }))
    jest.spyOn(CustomerScheme, 'updateOne').mockResolvedValue({ matchedCount: 1 })
    jest.spyOn(CustomerScheme, 'find').mockImplementation(() =>
      makeChainableQuery([{ scheme_id: { _id: schemeId, scheme_name: 'Daily', permitted_operation: 'B' }, scheme_opening_amount: 0 }]))
    const scheme = { _id: schemeId, scheme_name: 'Daily', status: 'A', permitted_operation: 'B', receipt_config: null }
    jest.spyOn(Scheme, 'findOne').mockImplementation(() => makeChainableQuery(scheme))
    jest.spyOn(Scheme, 'findById').mockImplementation(() => makeChainableQuery(scheme))
    jest.spyOn(Customer, 'findById').mockImplementation(() => makeChainableQuery({ _id: customerId, name: 'Cust', status: 'A' }))
    Transaction.findOne.mockImplementation(() =>
      makeChainableQuery({ balance_snapshot: { new_balance: t2UpdatedBalance } }),
    )
    const t3Id = new mongoose.Types.ObjectId()
    const createTxMock = jest.spyOn(Transaction, 'create').mockImplementation(async ([payload]) => [{ _id: t3Id, ...payload }])
    jest.spyOn(Transaction, 'findById').mockImplementation(() =>
      makeChainableQuery({
        _id: t3Id,
        receipt_no: 'REC-2026-0003',
        customer_id: { name: 'Cust', shop_name: '', phone: '' },
        scheme_id: { scheme_name: 'Daily', receipt_config: null },
        transact_amt: 25,
        transact_type: 'D',
        transact_mode: 'C',
        transaction_status: 'A',
        collect_date: new Date(),
      }))

    const nextTxRes = createMockRes()
    await createAgentTransaction(
      { auth: { sub: userId }, body: { customerId: customerId.toString(), schemeId: schemeId.toString(), amount: 25, type: 'D', mode: 'C' } },
      nextTxRes,
    )
    assert.equal(nextTxRes.statusCode, 201)
    assert.deepEqual(createTxMock.mock.calls[0][0][0].balance_snapshot, { opening_bal: 50, new_balance: 75 })
  })
})

describe('cancelTransaction rollback', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())


  it('writes later balance updates in batches of 500 instead of one large write', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const customerId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()
    const t1Id = new mongoose.Types.ObjectId()
    const laterRows = Array.from({ length: 1200 }, (_, i) => ({
      _id: new mongoose.Types.ObjectId(),
      transact_type: 'D',
      transact_amt: 1,
      collect_date: new Date(Date.UTC(2026, 0, 2) + i * 1000),
    }))

    jest.spyOn(Bank, 'findOne').mockImplementation(() => makeChainableQuery({ _id: new mongoose.Types.ObjectId(), user_id: userId }))
    jest.spyOn(Scheme, 'findById').mockImplementation(() => makeChainableQuery({ reset_opening_monthly: false }))
    jest.spyOn(Transaction, 'findOneAndUpdate').mockImplementation(() =>
      makeChainableQuery({
        _id: t1Id,
        receipt_no: 'REC-2026-0002',
        customer_id: { _id: customerId, name: 'Cust' },
        scheme_id: { _id: schemeId, scheme_name: 'Daily' },
        collect_date: new Date('2026-01-01T10:00:00Z'),
        transact_type: 'D',
        transact_amt: 100,
      }))
    jest.spyOn(Transaction, 'find').mockImplementation(() => streamingFind(laterRows))
    jest.spyOn(Transaction, 'findOne').mockImplementation(() => makeChainableQuery({ customer_id: customerId, scheme_id: schemeId }))
    jest.spyOn(CustomerScheme, 'findOne').mockImplementation(() => makeChainableQuery({ scheme_opening_amount: 0 }))
    const bulkWriteMock = jest.spyOn(Transaction, 'bulkWrite').mockImplementation(async () => ({ modifiedCount: 1 }))
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))

    const res = createMockRes()
    await cancelTransaction(
      { auth: { sub: userId }, params: { id: t1Id.toString() }, body: { reason: 'Wrong entry' } },
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.equal(JSON.stringify(bulkWriteMock.mock.calls.map((call) => call[0].length)), JSON.stringify([500, 500, 200]))
  })
  it('leaves the entry unchanged when balance recalculation fails', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = new mongoose.Types.ObjectId()
    const customerId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()
    const t1Id = new mongoose.Types.ObjectId()

    jest.spyOn(Bank, 'findOne').mockImplementation(() => makeChainableQuery({ _id: bankId, user_id: userId }))
    jest.spyOn(Transaction, 'findOne').mockImplementation(() =>
      makeChainableQuery({ _id: t1Id, customer_id: customerId, scheme_id: schemeId }))
    jest.spyOn(Transaction, 'findOneAndUpdate').mockImplementation(() =>
      makeChainableQuery({
        _id: t1Id,
        receipt_no: 'REC-2026-0001',
        customer_id: { _id: customerId, name: 'Cust' },
        scheme_id: { _id: schemeId, scheme_name: 'Daily' },
        collect_date: new Date('2026-01-01T10:00:00Z'),
        transact_type: 'D',
        transact_amt: 100,
      }))
    jest.spyOn(Transaction, 'find').mockImplementation(() => makeChainableQuery([{ _id: new mongoose.Types.ObjectId(), transact_type: 'D', transact_amt: 50 }]))
    jest.spyOn(Scheme, 'findById').mockImplementation(() => makeChainableQuery({ reset_opening_monthly: false }))
    jest.spyOn(CustomerScheme, 'findOne').mockImplementation(() => makeChainableQuery({ scheme_opening_amount: 0 }))
    jest.spyOn(Transaction, 'bulkWrite').mockImplementation(async () => {
      throw new Error('db down')
    })
    const revertMock = jest.spyOn(Transaction, 'updateOne').mockImplementation(async () => ({ modifiedCount: 1 }))
    const auditMock = jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))

    const res = createMockRes()
    await cancelTransaction({ auth: { sub: userId }, params: { id: t1Id.toString() }, body: { reason: 'Wrong entry' } }, res)

    assert.equal(res.statusCode, 500)
    // The failure aborts the whole transaction, so no separate revert write is needed.
    assert.equal(revertMock.mock.calls.length, 0)
    assert.equal(auditMock.mock.calls.length, 0)
  })
})

describe('requestTransactionCancellation handover lock', () => {
  beforeEach(() => stubDistributedTxLock())
  afterEach(() => restoreDistributedTxLock())

  it('checks and saves the cancellation under the same lock as handover confirm', async () => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const transactionId = new mongoose.Types.ObjectId()
    let saved = false

    jest.spyOn(Agent, 'findOne').mockImplementation(async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId(), user_id: userId }))
    jest.spyOn(Transaction, 'findOne').mockImplementation(() => ({ session: async () => ({
      _id: transactionId,
      receipt_no: 'R1',
      transaction_status: 'A',
      handover_status: 'pending',
      $session() {},
      async save() {
        saved = true
      },
    }) }))
    jest.spyOn(AuditLog, 'create').mockImplementation(async () => ({}))

    const req = { auth: { sub: userId }, params: { id: transactionId.toString() }, body: { reason: 'wrong amount' } }
    const res = createMockRes()

    await requestTransactionCancellation(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(saved, true)
    assert.equal(TxLock.findOneAndUpdate.mock.calls[0][0]._id, `handover_${agentId}`)
  })
})
