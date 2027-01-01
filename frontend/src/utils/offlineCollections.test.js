import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { applyOutboxToAgentHome, isSignedOutResult, resetPastMonthBalances, describeFailedEntries, entryTxId, entrySaved, withSchemeBalance } from './offlineCollections.js'

const pending = (type, amount, mode = 'C', extra = {}) => ({
  clientTxId: `tx-${type}-${amount}-${mode}`,
  status: 'pending',
  createdAt: '2026-01-01T00:00:00.000Z',
  payload: { customerId: 'c1', schemeId: 's1', type, amount, mode, transactTime: new Date().toISOString() },
  meta: { customerName: 'Asha', schemeName: 'Daily' },
  ...extra,
})

const homeData = () => ({
  customers: [{ _id: 'c1', balance: 1000, totalBalance: 1000, enrolledSchemes: [{ schemeId: 's1', balance: 500 }] }],
  todayTransactions: [{ _id: 'server-1' }],
  cashHold: { held: 2000, limit: 5000, remaining: 3000, utilization: 40 },
  today: { collected: 0, payouts: 0, net: 0 },
})

describe('applyOutboxToAgentHome', () => {
  it('keeps the balances the first slip showed, for a reprint', () => {
    const entry = { ...pending('D', 200), meta: { openingBalance: 1000, newBalance: 1200 } }
    const [row] = applyOutboxToAgentHome(homeData(), [entry]).todayTransactions

    assert.equal(row.openingBalance, 1000)
    assert.equal(row.newBalance, 1200)
  })

  it('keeps the first scheme balance when the entry is for another scheme', () => {
    const data = homeData()
    data.customers[0].enrolledSchemes.push({ schemeId: 's2', balance: 300 })
    const entry = pending('D', 100)
    entry.payload.schemeId = 's2'

    const [customer] = applyOutboxToAgentHome(data, [entry]).customers

    assert.equal(customer.balance, 1000)
    assert.equal(customer.totalBalance, 1100)
    assert.deepEqual(customer.enrolledSchemes.map((s) => s.balance), [500, 400])
  })

  it('updates each scheme when the entries cancel out for the customer', () => {
    const data = homeData()
    data.customers[0].enrolledSchemes.push({ schemeId: 's2', balance: 300 })
    const out = pending('W', 100)
    out.payload.schemeId = 's2'

    const result = applyOutboxToAgentHome(data, [pending('D', 100), out])

    assert.deepEqual(result.customers[0].enrolledSchemes.map((s) => s.balance), [600, 200])
  })

  it('keeps an entry from an earlier day out of today, but in balances and cash', () => {
    const old = pending('D', 200)
    old.payload.transactTime = '2026-12-29T10:00:00.000Z'

    const out = applyOutboxToAgentHome(homeData(), [old], new Date('2026-12-30T06:00:00.000Z'))

    assert.equal(out.cashHold.held, 2200)
    assert.equal(out.customers[0].balance, 1200)
    assert.equal(out.today.collected, 0)
    assert.deepEqual(out.todayTransactions.map((t) => Boolean(t.earlierDay)), [true, false])
  })

  it('applies cash deposits and withdrawals to balances, cash in hand and today totals', () => {
    const out = applyOutboxToAgentHome(homeData(), [pending('D', 200), pending('W', 50)])

    assert.equal(out.customers[0].balance, 1150)
    assert.equal(out.customers[0].totalBalance, 1150)
    assert.equal(out.customers[0].enrolledSchemes[0].balance, 650)
    assert.deepEqual(out.cashHold, { held: 2150, limit: 5000, remaining: 2850, utilization: 43 })
    assert.deepEqual(out.today, { collected: 200, payouts: 50, net: 150 })
  })

  it('changes balances but not cash in hand for transfers (mode T)', () => {
    const out = applyOutboxToAgentHome(homeData(), [pending('D', 300, 'T')])

    assert.equal(out.customers[0].balance, 1300)
    assert.equal(out.cashHold.held, 2000)
    assert.equal(out.today.collected, 300)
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

describe('withSchemeBalance', () => {
  it('changes the main balance only for the first scheme', () => {
    const customer = { balance: 500, enrolledSchemes: [{ schemeId: 'a', balance: 500 }, { schemeId: 'b', balance: 100 }] }
    const second = withSchemeBalance(customer, 'b', 300, 200)
    assert.equal(second.balance, 500)
    assert.deepEqual(second.enrolledSchemes[1], { schemeId: 'b', balance: 300, collectedMonth: 200 })
    assert.equal(withSchemeBalance(customer, 'a', 700, 200).balance, 700)
  })
})
