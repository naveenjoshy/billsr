import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { applyOutboxToAgentHome, isSignedOutResult, resetPastMonthBalances, describeFailedEntries, entryTxId, entrySaved } from './offlineCollections.js'

const pending = (type, amount, mode = 'C', extra = {}) => ({
  clientTxId: `tx-${type}-${amount}-${mode}`,
  status: 'pending',
  createdAt: '2026-01-01T00:00:00.000Z',
  payload: { customerId: 'c1', schemeId: 's1', type, amount, mode, transactTime: '2026-01-01T10:00:00.000Z' },
  meta: { customerName: 'Asha', schemeName: 'Daily' },
  ...extra,
})

const homeData = () => ({
  customers: [{ _id: 'c1', balance: 1000, totalBalance: 1000, enrolledSchemes: [{ schemeId: 's1', balance: 500 }] }],
  todayTransactions: [{ _id: 'server-1' }],
  agent: { cashInHand: 2000, todayDeposits: 0, todayWithdrawals: 0 },
})

describe('applyOutboxToAgentHome', () => {
  it('applies cash deposits and withdrawals to balances, cash in hand and today totals', () => {
    const out = applyOutboxToAgentHome(homeData(), [pending('D', 200), pending('W', 50)])

    assert.equal(out.customers[0].balance, 1150)
    assert.equal(out.customers[0].totalBalance, 1150)
    assert.equal(out.customers[0].enrolledSchemes[0].balance, 650)
    assert.equal(out.agent.cashInHand, 2150)
    assert.equal(out.agent.todayDeposits, 200)
    assert.equal(out.agent.todayWithdrawals, 50)
  })

  it('changes balances but not cash in hand for transfers (mode T)', () => {
    const out = applyOutboxToAgentHome(homeData(), [pending('D', 300, 'T')])

    assert.equal(out.customers[0].balance, 1300)
    assert.equal(out.agent.cashInHand, 2000)
    assert.equal(out.agent.todayDeposits, 300)
  })

  it('ignores items that are not pending and returns the same object when nothing is pending', () => {
    const data = homeData()
    assert.equal(applyOutboxToAgentHome(data, [pending('D', 200, 'C', { status: 'failed' })]), data)
    assert.equal(applyOutboxToAgentHome(data, []), data)
  })

  it('never takes a customer balance below zero', () => {
    const out = applyOutboxToAgentHome(homeData(), [pending('W', 1500)])
    assert.equal(out.customers[0].balance, 0)
  })

  it('shows queued items first in today transactions, marked as pending sync', () => {
    const out = applyOutboxToAgentHome(homeData(), [pending('D', 200)])
    const [offline, server] = out.todayTransactions

    assert.equal(offline.isOfflinePending, true)
    assert.equal(offline.status, 'Waiting to upload')
    assert.equal(offline.amount, 200)
    assert.equal(offline.customer, 'Asha')
    assert.equal(server._id, 'server-1')
  })
})

describe('isSignedOutResult', () => {
  it('is true only for a server answer that nobody is signed in', () => {
    assert.equal(isSignedOutResult({ type: 'auth/checkSession/fulfilled', payload: null }), true)
    assert.equal(isSignedOutResult({ type: 'auth/checkSession/fulfilled', payload: { name: 'Asha' } }), false)
  })

  it('is false for a network error, so the offline copy is kept', () => {
    assert.equal(isSignedOutResult({ type: 'auth/checkSession/rejected', error: { message: 'Network Error' } }), false)
  })
})

it('a saved copy from last month starts monthly-reset schemes at zero', () => {
  const data = { customers: [{ _id: 'c1', balance: 200, enrolledSchemes: [{ schemeId: 's1', balance: 200, resetsMonthly: true }, { schemeId: 's2', balance: 50 }] }] }
  const [customer] = resetPastMonthBalances(data, '2026-09-30T10:00:00Z', new Date('2026-09-30T19:00:00Z')).customers
  assert.equal(customer.balance, 0)
  assert.deepEqual(customer.enrolledSchemes.map((s) => s.balance), [0, 50])
  assert.equal(resetPastMonthBalances(data, '2026-09-30T10:00:00Z', new Date('2026-09-30T11:00:00Z')), data)
})

it('names the customer, amount, time and reason of every refused entry', () => {
  const entry = (name, amount, type, errorMessage) => ({
    payload: { amount, type, mode: 'C', transactTime: '2026-10-03T05:30:00Z' },
    meta: { customerName: name, accountNo: '1001', schemeName: 'Daily' },
    errorMessage,
  })
  const text = describeFailedEntries([entry('Asha', 1500, 'D', 'Too old'), entry('Ravi', 200, 'W', 'No balance')])
  for (const part of ['Asha, A/c 1001, Daily', 'Deposit ₹1,500 cash', '11:00', 'Reason: Too old', 'Ravi', 'Withdrawal ₹200 cash', 'Reason: No balance']) {
    assert.ok(text.includes(part), part)
  }
})

describe('entry ids', () => {
  const entry = { customerId: 'c1', schemeId: 's1', amount: 10, type: 'D', mode: 'C' }

  it('keeps one id until the entry is saved, then forgets it', () => {
    const id = entryTxId(entry, 0)
    assert.equal(entryTxId({ ...entry }, 1000), id)
    assert.notEqual(entryTxId({ ...entry, amount: 11 }, 1000), id)
    entrySaved(entry)
    assert.notEqual(entryTxId(entry, 2000), id)
  })

  it('gives a new id after 10 minutes', () => {
    entrySaved(entry)
    assert.notEqual(entryTxId(entry, 0), entryTxId(entry, 10 * 60 * 1000))
  })
})
