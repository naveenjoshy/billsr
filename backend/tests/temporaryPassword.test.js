import assert from 'node:assert/strict'
import { validatePassword } from '../middleware/validate.js'

it('holds temporary passwords to the secure password rule', () => {
  const check = (password) => {
    const errors = {}
    validatePassword(password, errors)
    return errors['user.password']
  }
  for (const weak of [undefined, 'secret123', 'password1!', 'PASSWORD1!', 'Password!!', 'Password12', 'Password 1!']) {
    assert.ok(check(weak), String(weak))
  }
  assert.equal(check('Temp#1234'), undefined)
})
