import { describe, it } from '@jest/globals'
import assert from 'node:assert/strict'
import { assertProductionSecrets } from '../utils/secrets.js'

const strong = 'a'.repeat(40)
const base = { NODE_ENV: 'production', JWT_SECRET: strong, JWT_REFRESH_SECRET: strong, OTP_SECRET: strong }

describe('production secret check', () => {
  it('accepts when the optional OTP key is unset', () => {
    assert.doesNotThrow(() => assertProductionSecrets(base))
  })

  it('rejects a weak JWT_OTP_SECRET when it is set', () => {
    assert.throws(() => assertProductionSecrets({ ...base, JWT_OTP_SECRET: 'abc' }), /JWT_OTP_SECRET/)
  })
})
