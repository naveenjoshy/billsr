// Refuses to run in production with a placeholder or short signing secret, since anyone who knows it can sign logins.
const SECRETS = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'OTP_SECRET']

export function assertProductionSecrets(env = process.env) {
  if (env.NODE_ENV !== 'production') return
  // JWT_OTP_SECRET is optional (it falls back to JWT_SECRET), but if it is set it must be strong too.
  const names = env.JWT_OTP_SECRET ? [...SECRETS, 'JWT_OTP_SECRET'] : SECRETS
  for (const name of names) {
    const value = env[name] || ''
    if (value.length < 32 || /change_me|your_/i.test(value)) {
      throw new Error(`${name} must be a random secret of at least 32 characters in production`)
    }
  }
}
