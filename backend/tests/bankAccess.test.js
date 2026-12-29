import assert from 'node:assert/strict'
import { isBankBlocked } from '../utils/bankAccess.js'
import { MAX_FAILED_LOGINS_PER_ACCOUNT, isKnownLogin, isLocked, recordFailure, rememberLogin } from '../utils/loginLockout.js'

const now = Date.now()
const past = new Date(now - 1000)
const future = new Date(now + 1000)
const bank = (license_expiry, account_status, grace_period_end) =>
  ({ license_expiry, compliance_status: { account_status, grace_period_end } })

describe('bank access', () => {
  it('blocks suspended banks and expired licences with no current grace period', () => {
    assert.equal(isBankBlocked(bank(future, 'Active'), now), false)
    assert.equal(isBankBlocked(bank(future, 'Suspended'), now), true)
    assert.equal(isBankBlocked(bank(past, 'Active'), now), true)
    assert.equal(isBankBlocked(bank(past, 'Grace', future), now), false)
    assert.equal(isBankBlocked(bank(past, 'Grace'), now), false)
    assert.equal(isBankBlocked(bank(past, 'Grace', past), now), true)
  })

  it('lets a known address past the account-wide lock', () => {
    rememberLogin('login|1.1.1.1|owner')
    for (let i = 0; i < MAX_FAILED_LOGINS_PER_ACCOUNT; i += 1) recordFailure('login|account|owner')
    assert.equal(isLocked('login|account|owner', MAX_FAILED_LOGINS_PER_ACCOUNT), true)
    assert.equal(isKnownLogin('login|1.1.1.1|owner'), true)
    assert.equal(isKnownLogin('login|2.2.2.2|owner'), false)
  })
})
