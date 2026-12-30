import { it } from 'node:test'
import assert from 'node:assert/strict'
import { confirmForSlip, forDates, canHandover } from './handoverSlip.js'

it('prints the totals the server saved, not the ones read before confirming', async () => {
  const slip = await confirmForSlip('2026-12-29', '2026-12-30', {
    getSummary: async () => ({ agentName: 'Asha', cashInHand: 500, transactionCount: 1, dailyBreakdown: ['day'] }),
    confirm: async () => ({ handover: { collected: { total: 700 }, payouts: { total: 0 }, cash_in_hand: 700, transaction_count: 2 } }),
  })

  assert.equal(slip.cashInHand, 700)
  assert.equal(slip.transactionCount, 2)
  assert.deepEqual(slip.collected, { total: 700 })
  assert.deepEqual([slip.agentName, slip.dailyBreakdown], ['Asha', ['day']])
})

it('drops a report once either date has changed', () => {
  const summary = { fromDate: '2026-12-29', toDate: '2026-12-30', cashInHand: 500 }

  assert.equal(forDates(summary, '2026-12-29', '2026-12-30'), summary)
  assert.equal(forDates(summary, '2026-12-28', '2026-12-30'), null)
  assert.equal(forDates(summary, '2026-12-29', '2026-12-29'), null)
})

it('keeps handover open while cash is held', () => {
  assert.equal(canHandover(false, 500), true)
  assert.equal(canHandover(true, 0), true)
  assert.equal(canHandover(false, 0), false)
})
