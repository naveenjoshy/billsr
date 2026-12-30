import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { toEnglish } from './englishOnly.js'

describe('toEnglish', () => {
  it('drops other scripts and emoji and keeps plain punctuation', () => {
    assert.equal(toEnglish('Ravi \u0D30\u0D3E\u{1F600}'), 'Ravi ')
    assert.equal(toEnglish('St. John\u2019s \u2014 #4\n'), "St. John's - #4\n")
  })
})
