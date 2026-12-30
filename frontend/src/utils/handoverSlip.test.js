import { it } from 'node:test'
import assert from 'node:assert/strict'
import { confirmForSlip } from './handoverSlip.js'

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
