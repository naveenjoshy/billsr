import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import {
  summarizeHandoverTransactions,
  createAgentTransaction,
  confirmHandover,
  requestTransactionCancellation,
} from '../controllers/agent.controller.js'
import {
  cancelTransaction,
} from '../controllers/bank.transactions.controller.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Handover } from '../models/Handover.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { TxLock } from '../models/TxLock.js'

const originalReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

function stubDistributedTxLock(t) {
  Object.defineProperty(mongoose.connection, 'readyState', {
    get: () => 1,
    configurable: true,
  })
  t.mock.method(TxLock, 'findOneAndUpdate', async () => ({}))
  t.mock.method(TxLock, 'deleteOne', async () => ({ deletedCount: 1 }))
}

function restoreDistributedTxLock(t) {
  t.mock.restoreAll()
  if (originalReadyStateDescriptor) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDescriptor)
  }
}

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
  }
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
  beforeEach((t) => stubDistributedTxLock(t))
  afterEach((t) => restoreDistributedTxLock(t))

  const ids = {
    userId: new mongoose.Types.ObjectId().toString(),
    agentId: new mongoose.Types.ObjectId(),
    bankId: new mongoose.Types.ObjectId(),
    customerId: new mongoose.Types.ObjectId().toString(),
    schemeId: new mongoose.Types.ObjectId().toString(),
  }

  function stubActiveContext(t, { permittedOperation = 'B', lastBalance = 500, lastCollectDate } = {}) {
    t.mock.method(Agent, 'findOne', async () => ({
      _id: ids.agentId,
      bank_id: ids.bankId,
      user_id: ids.userId,
    }))
    t.mock.method(Customer, 'findOne', async () => ({
      _id: ids.customerId,
      name: 'Test Customer',
      status: 'A',
      is_approved: true,
    }))
    t.mock.method(CustomerScheme, 'find', () =>
      makeChainableQuery([
        {
          scheme_id: { _id: ids.schemeId, scheme_name: 'Daily', permitted_operation: permittedOperation },
          scheme_opening_amount: 0,
        },
      ]),
    )
    t.mock.method(Scheme, 'findOne', () =>
      makeChainableQuery({
        _id: ids.schemeId,
        scheme_name: 'Daily',
        permitted_operation: permittedOperation,
        receipt_config: null,
      }),
    )
    t.mock.method(Transaction, 'findOne', () =>
      makeChainableQuery(
        lastBalance == null ? null : { balance_snapshot: { new_balance: lastBalance }, collect_date: lastCollectDate },
      ),
    )
  }

  it('rejects a withdrawal that exceeds the available ledger balance', async (t) => {
    stubActiveContext(t, { lastBalance: 500 })
    const createMock = t.mock.method(Transaction, 'create', async () => {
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
    assert.equal(createMock.mock.callCount(), 0)
  })

  it('rejects a withdrawal on a deposit-only scheme', async (t) => {
    stubActiveContext(t, { permittedOperation: 'S', lastBalance: 1000 })
    const createMock = t.mock.method(Transaction, 'create', async () => {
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
    assert.equal(createMock.mock.callCount(), 0)
  })

  it('allows a withdrawal within balance and records the reduced balance', async (t) => {
    stubActiveContext(t, { lastBalance: 500 })
    const txId = new mongoose.Types.ObjectId()
    const createMock = t.mock.method(Transaction, 'create', async (payload) => ({
      _id: txId,
      ...payload,
    }))
    t.mock.method(Transaction, 'findById', () =>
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
      }),
    )

    const req = {
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 200, type: 'W', mode: 'C' },
    }
    const res = createMockRes()

    await createAgentTransaction(req, res)

    assert.equal(res.statusCode, 201)
    assert.equal(createMock.mock.callCount(), 1)
    const createdPayload = createMock.mock.calls[0].arguments[0]
    assert.deepEqual(createdPayload.balance_snapshot, { opening_bal: 500, new_balance: 300 })
    assert.equal(res.body.transaction.newBalance, 300)
  })

  it('rejects future transaction dates and backdates older than 1 day', async (t) => {
    stubActiveContext(t, { lastBalance: 500 })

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
        transactTime: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      },
    }
    const tooOldRes = createMockRes()
    await createAgentTransaction(tooOldReq, tooOldRes)
    assert.equal(tooOldRes.statusCode, 400)
    assert.match(tooOldRes.body.message, /1 day/i)
  })

  it('allows a backdated transaction within 1 day', async (t) => {
    stubActiveContext(t, { lastBalance: 500 })
    const txId = new mongoose.Types.ObjectId()
    const backdated = new Date(Date.now() - 12 * 60 * 60 * 1000)
    const createMock = t.mock.method(Transaction, 'create', async (payload) => ({
      _id: txId,
      ...payload,
    }))
    t.mock.method(Transaction, 'findById', () =>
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
      }),
    )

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
    assert.equal(createMock.mock.callCount(), 1)
    assert.equal(createMock.mock.calls[0].arguments[0].collect_date.getTime(), backdated.getTime())
  })

  it('rejects a backdated entry older than the latest entry so the running balance stays correct', async (t) => {
    const latestAt = new Date(Date.now() - 60 * 60 * 1000)
    stubActiveContext(t, { lastBalance: 500, lastCollectDate: latestAt })
    const createMock = t.mock.method(Transaction, 'create', async () => {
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
    assert.equal(createMock.mock.callCount(), 0)
  })

  it('returns existing transaction idempotently when clientTxId was already recorded', async (t) => {
    stubActiveContext(t, { lastBalance: 500 })
    const existingId = new mongoose.Types.ObjectId()
    t.mock.method(Transaction, 'findOne', (query) => {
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
    const createMock = t.mock.method(Transaction, 'create', async () => {
      throw new Error('Transaction.create should not be called on idempotent replay')
    })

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
    assert.equal(createMock.mock.callCount(), 0)
  })

  it('rejects a reused clientTxId that was recorded with a different amount', async (t) => {
    stubActiveContext(t, { lastBalance: 500 })
    t.mock.method(Transaction, 'findOne', (query) =>
      makeChainableQuery(query?.client_tx_id === 'offline-tx-456'
        ? {
          _id: new mongoose.Types.ObjectId(),
          customer_id: { _id: ids.customerId },
          transact_amt: 200,
          transact_type: 'D',
        }
        : null),
    )
    const createMock = t.mock.method(Transaction, 'create', async () => {
      throw new Error('Transaction.create should not be called on a conflicting replay')
    })

    const res = createMockRes()
    await createAgentTransaction({
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 300, type: 'D', mode: 'C', clientTxId: 'offline-tx-456' },
    }, res)

    assert.equal(res.statusCode, 409)
    assert.equal(createMock.mock.callCount(), 0)
  })

  it('rejects a duplicate-key race whose existing transaction has a different amount', async (t) => {
    stubActiveContext(t, { lastBalance: 500 })
    let clientLookups = 0
    t.mock.method(Transaction, 'findOne', (query) => {
      if (!query?.client_tx_id) return makeChainableQuery(null)
      clientLookups += 1
      // First lookup (early replay check) finds nothing; the lookup after the duplicate-key error finds the other request's row.
      return makeChainableQuery(clientLookups === 1 ? null : {
        _id: new mongoose.Types.ObjectId(),
        customer_id: ids.customerId,
        transact_amt: 200,
        transact_type: 'D',
      })
    })
    const createMock = t.mock.method(Transaction, 'create', async () => {
      const err = new Error('E11000 duplicate key error collection: transactions index: client_tx_id')
      err.code = 11000
      err.keyPattern = { client_tx_id: 1 }
      throw err
    })

    const res = createMockRes()
    await createAgentTransaction({
      auth: { sub: ids.userId },
      body: { customerId: ids.customerId, schemeId: ids.schemeId, amount: 300, type: 'D', mode: 'C', clientTxId: 'offline-tx-789' },
    }, res)

    assert.equal(res.statusCode, 409)
    assert.equal(createMock.mock.callCount(), 1)
    assert.equal(res.body.transaction, undefined)
  })

  it('allows a live transaction later today even when a handover for today set last_handover_date to end of day', async (t) => {
    const endOfToday = new Date()
    endOfToday.setHours(23, 59, 59, 999)
    const earlierToday = new Date(Date.now() - 10 * 60 * 1000)

    stubActiveContext(t, { lastBalance: 500 })
    t.mock.method(Agent, 'findOne', async () => ({
      _id: ids.agentId,
      bank_id: ids.bankId,
      last_handover_date: endOfToday,
    }))
    t.mock.method(Handover, 'findOne', () =>
      makeChainableQuery({ confirmed_at: earlierToday }),
    )
    const txId = new mongoose.Types.ObjectId()
    const createMock = t.mock.method(Transaction, 'create', async (payload) => ({
      _id: txId,
      ...payload,
    }))
    t.mock.method(Transaction, 'findById', () =>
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
      }),
    )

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
    assert.equal(createMock.mock.callCount(), 1)
  })
})

describe('confirmHandover idempotent re-run', () => {
  beforeEach((t) => stubDistributedTxLock(t))
  afterEach((t) => restoreDistributedTxLock(t))

  it('creates a new handover for un-handed-over cash even when an earlier handover overlaps the window', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const pendingAt = new Date('2026-01-05T10:00:00.000Z')
    const agentDoc = {
      _id: agentId,
      bank_id: new mongoose.Types.ObjectId(),
      user_id: userId,
      last_handover_date: new Date('2026-01-03T23:59:59.999Z'),
      audit_trail: {},
      async save() {},
    }

    t.mock.method(Agent, 'findOne', async () => agentDoc)
    t.mock.method(Handover, 'findOne', () =>
      makeChainableQuery({ _id: new mongoose.Types.ObjectId(), agent_id: agentId, to_date: new Date('2026-01-04T18:29:59.999Z'), requested_to_date: new Date('2026-01-04T23:59:59.999Z'), confirmed_at: new Date('2026-01-04T20:00:00.000Z') }),
    )
    t.mock.method(Transaction, 'updateMany', async () => ({ modifiedCount: 0 }))
    t.mock.method(Transaction, 'find', (filter) =>
      makeChainableQuery(filter.transaction_status === 'P'
        ? []
        : [{ transact_type: 'D', transact_mode: 'C', transact_amt: 500, collect_date: pendingAt }]),
    )
    const createHandoverMock = t.mock.method(Handover, 'create', async ([doc]) => [{ _id: new mongoose.Types.ObjectId(), ...doc }])

    const req = { auth: { sub: userId }, body: { fromDate: '2026-01-02', toDate: '2026-01-06' } }
    const res = createMockRes()

    await confirmHandover(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.message, 'Handover confirmed.')
    assert.equal(createHandoverMock.mock.callCount(), 1)
    assert.equal(createHandoverMock.mock.calls[0].arguments[0][0].transaction_count, 1)
  })

  it('re-runs transaction marking and updates agent pointer when partial-window handover already exists', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const handoverId = new mongoose.Types.ObjectId()
    const existingToDate = new Date('2026-01-03T18:30:00.000Z')
    const requestedToDate = new Date('2026-01-10T23:59:59.999Z')
    const confirmedAt = new Date('2026-01-10T20:00:00.000Z')

    let agentSaved = false
    const agentDoc = {
      _id: agentId,
      bank_id: new mongoose.Types.ObjectId(),
      user_id: userId,
      last_handover_date: new Date('2026-01-01T23:59:59.999Z'),
      audit_trail: {},
      async save() {
        agentSaved = true
      },
    }

    t.mock.method(Agent, 'findOne', async () => agentDoc)
    const findHandoverMock = t.mock.method(Handover, 'findOne', () =>
      makeChainableQuery({
        _id: handoverId,
        agent_id: agentId,
        to_date: existingToDate,
        requested_to_date: requestedToDate,
        confirmed_at: confirmedAt,
      }),
    )
    const createHandoverMock = t.mock.method(Handover, 'create', async () => {
      throw new Error('Handover.create should not be called on re-run')
    })
    const updateManyMock = t.mock.method(Transaction, 'updateMany', async () => ({ modifiedCount: 2 }))
    // No un-handed-over cash after the earlier confirm, so the existing record is returned.
    t.mock.method(Transaction, 'find', () => makeChainableQuery([]))

    const req = {
      auth: { sub: userId },
      body: { fromDate: '2026-01-02', toDate: '2026-01-10' },
    }
    const res = createMockRes()

    await confirmHandover(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.message, 'Handover already confirmed.')
    assert.equal(createHandoverMock.mock.callCount(), 0)
    assert.equal(findHandoverMock.mock.calls[0].arguments[0].$or.length, 2)
    assert.equal(updateManyMock.mock.callCount(), 1)

    const [filter, update] = updateManyMock.mock.calls[0].arguments
    assert.deepEqual(filter.agent_id, agentId)
    assert.deepEqual(filter.handover_status, { $ne: 'handed_over' })
    assert.deepEqual(filter.collect_date, { $lte: existingToDate })
    assert.deepEqual(filter.created_at, { $lte: confirmedAt })
    assert.deepEqual(update, { $set: { handover_status: 'handed_over', handover_id: handoverId } })

    assert.equal(agentSaved, true)
    assert.deepEqual(agentDoc.last_handover_date, requestedToDate)
    assert.deepEqual(res.body.lastHandoverDate, requestedToDate)
  })

  it('blocks a handover while transactions are pending cancellation from the bank', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const agentDoc = {
      _id: agentId,
      bank_id: new mongoose.Types.ObjectId(),
      user_id: userId,
      last_handover_date: null,
      audit_trail: {},
      async save() {},
    }

    t.mock.method(Agent, 'findOne', async () => agentDoc)
    const findMock = t.mock.method(Transaction, 'find', (filter) =>
      makeChainableQuery(filter.transaction_status === 'P'
        ? [{ _id: new mongoose.Types.ObjectId() }, { _id: new mongoose.Types.ObjectId() }]
        : []),
    )
    const createHandoverMock = t.mock.method(Handover, 'create', async () => {
      throw new Error('Handover.create should not be called while cancellations are pending')
    })
    const updateManyMock = t.mock.method(Transaction, 'updateMany', async () => {
      throw new Error('Transaction.updateMany should not be called while cancellations are pending')
    })

    const req = { auth: { sub: userId }, body: { fromDate: '2026-01-02', toDate: '2026-01-06' } }
    const res = createMockRes()

    await confirmHandover(req, res)

    assert.equal(res.statusCode, 400)
    assert.match(res.body.message, /pending cancellation approval from the bank/)
    assert.equal(findMock.mock.calls[0].arguments[0].transaction_status, 'P')
    assert.equal(createHandoverMock.mock.callCount(), 0)
    assert.equal(updateManyMock.mock.callCount(), 0)
  })
})

describe('cancelTransaction handover guard', () => {
  beforeEach((t) => stubDistributedTxLock(t))
  afterEach((t) => restoreDistributedTxLock(t))

  it('returns 409 when cancelling a handed-over row and filters out handed_over status', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = new mongoose.Types.ObjectId()
    const txId = new mongoose.Types.ObjectId().toString()

    t.mock.method(Bank, 'findOne', () => makeChainableQuery({ _id: bankId, user_id: userId }))
    t.mock.method(Transaction, 'findOne', () =>
      makeChainableQuery({
        _id: txId,
        customer_id: new mongoose.Types.ObjectId(),
        scheme_id: new mongoose.Types.ObjectId(),
      }),
    )
    const findOneAndUpdateMock = t.mock.method(Transaction, 'findOneAndUpdate', () =>
      makeChainableQuery(null),
    )

    const req = {
      auth: { sub: userId },
      params: { id: txId },
      body: { reason: 'Duplicate entry' },
    }
    const res = createMockRes()

    await cancelTransaction(req, res)

    assert.equal(res.statusCode, 409)
    assert.equal(findOneAndUpdateMock.mock.callCount(), 1)
    const [filter] = findOneAndUpdateMock.mock.calls[0].arguments
    assert.equal(filter.transaction_status, 'P')
    assert.deepEqual(filter.handover_status, { $ne: 'handed_over' })
  })

  it('recalculates opening_bal and new_balance for later rows when an earlier transaction is cancelled', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = new mongoose.Types.ObjectId()
    const customerId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()
    const t1Id = new mongoose.Types.ObjectId()
    const t2Id = new mongoose.Types.ObjectId()
    const t1Date = new Date('2026-01-01T10:00:00Z')

    t.mock.method(Bank, 'findOne', () => makeChainableQuery({ _id: bankId, user_id: userId }))
    t.mock.method(Scheme, 'findById', () => makeChainableQuery({ reset_opening_monthly: false }))
    t.mock.method(Transaction, 'findOneAndUpdate', () =>
      makeChainableQuery({
        _id: t1Id,
        receipt_no: 'REC-2026-0001',
        customer_id: { _id: customerId, name: 'Cust' },
        scheme_id: { _id: schemeId, scheme_name: 'Daily' },
        collect_date: t1Date,
        transact_type: 'D',
        transact_amt: 100,
      }),
    )
    t.mock.method(Transaction, 'find', () =>
      makeChainableQuery([
        { _id: t2Id, transact_type: 'D', transact_amt: 50 },
      ]),
    )
    t.mock.method(Transaction, 'findOne', (filter) =>
      makeChainableQuery(
        filter?._id ? { _id: t1Id, customer_id: customerId, scheme_id: schemeId } : null,
      ),
    )
    t.mock.method(CustomerScheme, 'findOne', () =>
      makeChainableQuery({ scheme_opening_amount: 0 }),
    )
    const bulkWriteMock = t.mock.method(Transaction, 'bulkWrite', async () => ({ modifiedCount: 1 }))
    t.mock.method(AuditLog, 'create', async () => ({}))

    const res = createMockRes()
    await cancelTransaction(
      { auth: { sub: userId }, params: { id: t1Id.toString() }, body: { reason: 'Wrong entry' } },
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.equal(bulkWriteMock.mock.callCount(), 1)
    const ops = bulkWriteMock.mock.calls[0].arguments[0]
    assert.equal(ops.length, 1)
    assert.deepEqual(ops[0].updateOne.filter, { _id: t2Id })
    assert.deepEqual(ops[0].updateOne.update, {
      $set: { 'balance_snapshot.opening_bal': 0, 'balance_snapshot.new_balance': 50 },
    })

    // Subsequent deposit starts from T2's recalculated balance (50), not the stale pre-cancel balance (150).
    const t2UpdatedBalance = ops[0].updateOne.update.$set['balance_snapshot.new_balance']
    t.mock.method(Agent, 'findOne', async () => ({ _id: new mongoose.Types.ObjectId(), bank_id: bankId, user_id: userId }))
    t.mock.method(Customer, 'findOne', async () => ({ _id: customerId, name: 'Cust', status: 'A', is_approved: true }))
    t.mock.method(CustomerScheme, 'find', () =>
      makeChainableQuery([{ scheme_id: { _id: schemeId, scheme_name: 'Daily', permitted_operation: 'B' }, scheme_opening_amount: 0 }]),
    )
    t.mock.method(Scheme, 'findOne', () =>
      makeChainableQuery({ _id: schemeId, scheme_name: 'Daily', permitted_operation: 'B', receipt_config: null }),
    )
    Transaction.findOne.mock.mockImplementation(() =>
      makeChainableQuery({ balance_snapshot: { new_balance: t2UpdatedBalance } }),
    )
    const t3Id = new mongoose.Types.ObjectId()
    const createTxMock = t.mock.method(Transaction, 'create', async (payload) => ({ _id: t3Id, ...payload }))
    t.mock.method(Transaction, 'findById', () =>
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
      }),
    )

    const nextTxRes = createMockRes()
    await createAgentTransaction(
      { auth: { sub: userId }, body: { customerId: customerId.toString(), schemeId: schemeId.toString(), amount: 25, type: 'D', mode: 'C' } },
      nextTxRes,
    )
    assert.equal(nextTxRes.statusCode, 201)
    assert.deepEqual(createTxMock.mock.calls[0].arguments[0].balance_snapshot, { opening_bal: 50, new_balance: 75 })
  })
})

describe('cancelTransaction rollback', () => {
  beforeEach((t) => stubDistributedTxLock(t))
  afterEach((t) => restoreDistributedTxLock(t))

  it('puts the entry back to pending when balance recalculation fails', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const bankId = new mongoose.Types.ObjectId()
    const customerId = new mongoose.Types.ObjectId()
    const schemeId = new mongoose.Types.ObjectId()
    const t1Id = new mongoose.Types.ObjectId()

    t.mock.method(Bank, 'findOne', () => makeChainableQuery({ _id: bankId, user_id: userId }))
    t.mock.method(Transaction, 'findOne', () =>
      makeChainableQuery({ _id: t1Id, customer_id: customerId, scheme_id: schemeId }),
    )
    t.mock.method(Transaction, 'findOneAndUpdate', () =>
      makeChainableQuery({
        _id: t1Id,
        receipt_no: 'REC-2026-0001',
        customer_id: { _id: customerId, name: 'Cust' },
        scheme_id: { _id: schemeId, scheme_name: 'Daily' },
        collect_date: new Date('2026-01-01T10:00:00Z'),
        transact_type: 'D',
        transact_amt: 100,
      }),
    )
    t.mock.method(Transaction, 'find', () => makeChainableQuery([{ _id: new mongoose.Types.ObjectId(), transact_type: 'D', transact_amt: 50 }]))
    t.mock.method(Scheme, 'findById', () => makeChainableQuery({ reset_opening_monthly: false }))
    t.mock.method(CustomerScheme, 'findOne', () => makeChainableQuery({ scheme_opening_amount: 0 }))
    t.mock.method(Transaction, 'bulkWrite', async () => {
      throw new Error('db down')
    })
    const revertMock = t.mock.method(Transaction, 'updateOne', async () => ({ modifiedCount: 1 }))
    const auditMock = t.mock.method(AuditLog, 'create', async () => ({}))

    const res = createMockRes()
    await cancelTransaction({ auth: { sub: userId }, params: { id: t1Id.toString() }, body: { reason: 'Wrong entry' } }, res)

    assert.equal(res.statusCode, 500)
    assert.equal(revertMock.mock.callCount(), 1)
    assert.deepEqual(revertMock.mock.calls[0].arguments[0], { _id: t1Id })
    assert.deepEqual(revertMock.mock.calls[0].arguments[1], {
      $set: { transaction_status: 'P', 'cancellation_info.reviewed_by': null },
    })
    assert.equal(auditMock.mock.callCount(), 0)
  })
})

describe('requestTransactionCancellation handover lock', () => {
  beforeEach((t) => stubDistributedTxLock(t))
  afterEach((t) => restoreDistributedTxLock(t))

  it('checks and saves the cancellation under the same lock as handover confirm', async (t) => {
    const userId = new mongoose.Types.ObjectId().toString()
    const agentId = new mongoose.Types.ObjectId()
    const transactionId = new mongoose.Types.ObjectId()
    let saved = false

    t.mock.method(Agent, 'findOne', async () => ({ _id: agentId, bank_id: new mongoose.Types.ObjectId(), user_id: userId }))
    t.mock.method(Transaction, 'findOne', async () => ({
      _id: transactionId,
      receipt_no: 'R1',
      transaction_status: 'A',
      handover_status: 'pending',
      async save() {
        saved = true
      },
    }))
    t.mock.method(AuditLog, 'create', async () => ({}))

    const req = { auth: { sub: userId }, params: { id: transactionId.toString() }, body: { reason: 'wrong amount' } }
    const res = createMockRes()

    await requestTransactionCancellation(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(saved, true)
    assert.equal(TxLock.findOneAndUpdate.mock.calls[0].arguments[0]._id, `handover_${agentId}`)
  })
})
