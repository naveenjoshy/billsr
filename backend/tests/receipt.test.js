import { describe, it } from '@jest/globals'
import assert from 'node:assert/strict'
import { buildReceiptNo, randomAgentCode } from '../utils/receipt.js'

describe('receipt numbers', () => {
  it('builds REC-<ddmmyyyy><hhmm in IST><agent code><8-digit sequence>', () => {
    // 10:30 UTC is 16:00 in India.
    const receiptNo = buildReceiptNo({ txTime: '2026-12-28T10:30:00Z', agentCode: 'JEN', seq: 1 })
    assert.equal(receiptNo, 'REC-28122026' + '1600' + 'JEN' + '00000001')
  })

  it('pads the sequence to eight digits and keeps the date in IST across midnight', () => {
    // 20:00 UTC on 27 Dec is 01:30 on 28 Dec in India.
    const receiptNo = buildReceiptNo({ txTime: '2026-12-27T20:00:00Z', agentCode: 'ABC', seq: 123456 })
    assert.equal(receiptNo, 'REC-28122026' + '0130' + 'ABC' + '00123456')
  })

  it('draws agent codes of three capital letters', () => {
    for (let i = 0; i < 50; i++) assert.match(randomAgentCode(), /^[A-Z]{3}$/)
  })
})
