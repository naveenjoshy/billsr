import { it } from 'node:test'
import assert from 'node:assert/strict'
import { isNewPasswordReady } from './passwordRules.js'

it('is ready only for a strong password that is typed the same twice', () => {
  assert.equal(isNewPasswordReady('', ''), false)
  assert.equal(isNewPasswordReady('password1!', 'password1!'), false)
  assert.equal(isNewPasswordReady('Password 1!', 'Password 1!'), false)
  assert.equal(isNewPasswordReady('Password1!', 'Password1'), false)
  assert.equal(isNewPasswordReady('Password1!', 'Password1!'), true)
})
