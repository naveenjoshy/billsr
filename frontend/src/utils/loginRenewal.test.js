import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isSessionGone } from './loginRenewal.js'

describe('isSessionGone', () => {
  it('is true when the server answers 401', () => {
    assert.equal(isSessionGone({ response: { status: 401 } }), true)
  })

  it('is false for a network drop, so renewal keeps trying', () => {
    assert.equal(isSessionGone(new Error('Network Error')), false)
  })

  it('is false for a server error', () => {
    assert.equal(isSessionGone({ response: { status: 500 } }), false)
  })
})
