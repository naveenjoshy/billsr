import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ThermalReceiptSlip from './ThermalReceiptSlip'

const field = (field_name, data_type = 'string') => ({ field_name, data_type, is_mandatory: false, print_order: 1 })
const base = { amountVal: 500, openingBal: 4210, newBal: 4710, monthlyTarget: 15000, isDeposit: true }
const render = (props) => renderToStaticMarkup(<ThermalReceiptSlip {...base} {...props} />)

describe('ThermalReceiptSlip per-scheme rows', () => {
  it('prints previous balance and balance remaining to target from the scheme config', () => {
    const html = render({
      receiptFields: [field('Previous Balance', 'currency'), field('Balance Remaining to Target', 'currency'), field('Transaction Amount & Mode', 'currency')],
    })
    expect(html).toContain('PREVIOUS BALANCE:')
    expect(html).toContain('BALANCE TO TARGET:')
    expect(html).toContain('₹4,210.00')
    expect(html).toContain('₹10,290.00')
    expect(html).toContain('AMOUNT COLLECTED:')
    expect(html).not.toContain('NEW BALANCE:')
  })

  it('prints nothing for header rows the scheme does not configure', () => {
    const html = render({ receiptFields: [field('Monthly Target', 'currency')] })
    expect(html).toContain('MONTHLY TARGET:')
    expect(html).not.toContain('REC NO:')
    expect(html).not.toContain('DATE/TIME:')
    expect(html).not.toContain('AGENT:')
    expect(html).not.toContain('AMOUNT COLLECTED:')
  })

  it('shows a dash when the customer has no target', () => {
    const html = render({ monthlyTarget: null, receiptFields: [field('Balance Remaining to Target', 'currency')] })
    expect(html).toContain('BALANCE TO TARGET:')
    expect(html).toContain('<span class="thermal-val">—</span>')
  })

  it('keeps the default layout for the standard generic balance field', () => {
    const html = render({ receiptFields: [field('Receipt Reference Number'), field('Ledger Balance Snapshot', 'currency'), field('Transaction Amount & Mode', 'currency')] })
    expect(html).toContain('OPENING BALANCE:')
    expect(html).toContain('NEW BALANCE:')
    expect(html).toContain('REC NO:')
  })

  it('always prints bank and agent phone, even when the scheme configures neither', () => {
    const html = render({ bankPhone: '+91 80000 12345', agentPhone: '+91 98765 43210', receiptFields: [field('Monthly Target', 'currency')] })
    expect(html).toContain('BANK PHONE: +91 80000 12345')
    expect(html).toContain('AGENT PHONE:</span><span class="thermal-val">+91 98765 43210')
  })

  it('prints a dash when bank or agent phone is missing', () => {
    const html = render({ receiptFields: [] })
    expect(html).toContain('BANK PHONE: —')
    expect(html).toContain('AGENT PHONE:</span><span class="thermal-val">—')
  })
})
