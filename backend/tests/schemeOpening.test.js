import assert from 'node:assert/strict'
import { replayBalance, roundMoney, startsNewCycle } from '../utils/schemeOpening.js'

describe('roundMoney', () => {
  it('rounds half-paise amounts up instead of down', () => {
    assert.equal(roundMoney(1.005), 1.01)
    assert.equal(roundMoney(10.005), 10.01)
    assert.equal(roundMoney(2.675), 2.68)
    assert.equal(roundMoney(9999999.995), 10000000)
    assert.equal(roundMoney(1234.565), 1234.57)
  })

  it('keeps values that already have two decimals unchanged', () => {
    assert.equal(roundMoney(0.1 + 0.2), 0.3)
    assert.equal(roundMoney(99.99), 99.99)
  })
})

describe('monthly opening reset', () => {
  it('starts a new cycle only when a reset scheme moves to a later month', () => {
    const dec = new Date(2026, 11, 30, 18)
    const jan = new Date(2027, 0, 1, 9)
    assert.equal(startsNewCycle(dec, jan, true), true)
    assert.equal(startsNewCycle(dec, jan, false), false)
    assert.equal(startsNewCycle(jan, new Date(2027, 0, 31), true), false)
    assert.equal(startsNewCycle(undefined, jan, true), false)
  })

  it('replays deposits and withdrawals from the given opening, never below zero', () => {
    const txs = [
      { transact_type: 'D', transact_amt: 100 },
      { transact_type: 'W', transact_amt: 30 },
      { transact_type: 'W', transact_amt: 500 },
    ]
    assert.equal(replayBalance(txs, 0), 0)
    assert.equal(replayBalance(txs.slice(0, 2), 50), 120)
  })
})
