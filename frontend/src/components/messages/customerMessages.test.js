import { describe, expect, it } from 'vitest'
import { buildAgentCustomerStatementMessage } from './AgentCustomerStatementMessageTemplate'
import { buildBankCustomerStatementMessage } from './BankCustomerStatementMessageTemplate'
import { buildQrPassShareMessage } from './QrPassMessageTemplate'
import { buildTransactionEReceiptMessage } from './TransactionEReceiptTemplate'
import { buildTransactionSmsMessage } from './TransactionSmsTemplate'

const reportData = { customer: { name: 'A' } }

describe('messages to customers', () => {
  it('statements show the month reset, only when there is one', () => {
    for (const build of [buildAgentCustomerStatementMessage, buildBankCustomerStatementMessage]) {
      expect(build({ reportData: { ...reportData, summary: { resetAmount: 500 } } })).toMatch(/Month reset:\* -₹\s?500/)
      expect(build({ reportData })).not.toMatch(/Month reset/)
    }
  })

  it('all end with the link to the customer page', () => {
    const messages = [
      buildAgentCustomerStatementMessage({ reportData }),
      buildBankCustomerStatementMessage({ reportData }),
      buildQrPassShareMessage({ customer: { _id: '1', name: 'A' }, qrValue: 'Q' }),
      buildTransactionEReceiptMessage({}),
      buildTransactionEReceiptMessage({ isDuplicate: true }),
      buildTransactionSmsMessage({}),
      buildTransactionSmsMessage({ isDuplicate: true }),
    ]
    for (const message of messages) expect(message).toMatch(/ \/customer$/)
  })
})
