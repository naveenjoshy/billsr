import assert from 'node:assert/strict'
import { sendIfDuplicateUser } from '../utils/duplicateUser.js'
import { createMockRes } from './helpers.js'

describe('sendIfDuplicateUser', () => {
  it('answers 409 naming the field when a user ID is already taken', () => {
    const res = createMockRes()
    const handled = sendIfDuplicateUser({ code: 11000, keyPattern: { userID: 1 } }, res)

    assert.equal(handled, true)
    assert.equal(res.statusCode, 409)
    assert.equal(res.body.message, 'User ID is already in use')
    assert.deepEqual(res.body.errors, { 'user.userID': 'User ID is already in use' })
  })

  it('leaves other errors to the caller', () => {
    const res = createMockRes()
    assert.equal(sendIfDuplicateUser(new Error('boom'), res), false)
    assert.equal(res.body, null)
  })
})
