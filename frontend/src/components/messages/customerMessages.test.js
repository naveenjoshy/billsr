import { describe, expect, it } from 'vitest'
import { buildAgentCustomerStatementMessage } from './AgentCustomerStatementMessageTemplate'
import { buildBankCustomerStatementMessage } from './BankCustomerStatementMessageTemplate'
import { buildQrPassShareMessage } from './QrPassMessageTemplate'
import { buildTransactionEReceiptMessage } from './TransactionEReceiptTemplate'
import { buildTransactionSmsMessage } from './TransactionSmsTemplate'

const reportData = { customer: { name: 'A' } }

describe('messages to customers', () => {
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
