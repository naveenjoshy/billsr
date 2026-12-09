import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { csvCell } from './csv.js'

describe('csvCell', () => {
  it('doubles quotes inside a value so the row keeps its columns', () => {
    assert.equal(csvCell('Ravi "RS" Stores'), '"Ravi ""RS"" Stores"')
  })

  it('keeps commas inside the quotes', () => {
    assert.equal(csvCell('Deposit of 1,500.00'), '"Deposit of 1,500.00"')
  })

  it('stops a formula from running in a spreadsheet', () => {
    assert.equal(csvCell('=HYPERLINK("http://evil.example","Open")'), '"\'=HYPERLINK(""http://evil.example"",""Open"")"')
    assert.equal(csvCell('+1+1'), '"\'+1+1"')
    assert.equal(csvCell('-2'), '"\'-2"')
    assert.equal(csvCell('@SUM(A1)'), '"\'@SUM(A1)"')
  })

  it('writes empty values as an empty quoted cell', () => {
    assert.equal(csvCell(undefined), '""')
    assert.equal(csvCell(null), '""')
    assert.equal(csvCell(''), '""')
  })
})
