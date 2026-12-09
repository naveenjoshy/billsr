import { assertProductionSecrets } from '../utils/secrets.js'

const RANDOM = 'k8Hq2vLx9mWzT4nRfB7cYd1pGs6JeUaN'

describe('production secrets', () => {
  it('refuses the placeholder from the example file in production', () => {
    const env = { NODE_ENV: 'production', JWT_SECRET: 'your_super_secret_jwt_key_change_me', JWT_REFRESH_SECRET: RANDOM, OTP_SECRET: RANDOM }
    expect(() => assertProductionSecrets(env)).toThrow(/JWT_SECRET must be a random secret/)
  })

  it('refuses a short secret in production', () => {
    const env = { NODE_ENV: 'production', JWT_SECRET: RANDOM, JWT_REFRESH_SECRET: RANDOM, OTP_SECRET: 'short' }
    expect(() => assertProductionSecrets(env)).toThrow(/OTP_SECRET/)
  })

  it('accepts random secrets in production', () => {
    const env = { NODE_ENV: 'production', JWT_SECRET: RANDOM, JWT_REFRESH_SECRET: RANDOM, OTP_SECRET: RANDOM }
    expect(() => assertProductionSecrets(env)).not.toThrow()
  })

  it('does not check secrets outside production', () => {
    expect(() => assertProductionSecrets({ NODE_ENV: 'development', JWT_SECRET: 'your_super_secret_jwt_key_change_me' })).not.toThrow()
  })
})
