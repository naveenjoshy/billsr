import assert from 'node:assert/strict'
import { roundMoney } from '../utils/schemeOpening.js'

describe('roundMoney', () => {
  it('rounds halves away from zero on both signs', () => {
    assert.equal(roundMoney(2.345), 2.35)
    assert.equal(roundMoney(-2.345), -2.35)
    assert.equal(roundMoney(1.005), 1.01)
    assert.equal(roundMoney(-1.005), -1.01)
  })

  it('leaves whole paisa alone and treats tiny amounts as zero', () => {
    assert.equal(roundMoney(10.5), 10.5)
    assert.equal(roundMoney(-0.004), 0)
    assert.equal(roundMoney('12.345'), 12.35)
  })
})
