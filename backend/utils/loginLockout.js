export const MAX_FAILED_LOGINS = 5
// Looser limit per account across all IP addresses: stops guessing spread over many addresses, but a
// lockout from one address alone still needs many more failures.
export const MAX_FAILED_LOGINS_PER_ACCOUNT = 20
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000
// Failed attempts per key (login or password reset, keyed by client IP and identifier), so one attacker
// cannot lock a user out for everyone else. In memory: safe only because the README requires one backend process.
const failedAttempts = new Map()
export const isLocked = (key, max = MAX_FAILED_LOGINS) => {
  const entry = failedAttempts.get(key)
  return Boolean(entry && entry.count >= max && entry.until > Date.now())
}
let lastSweep = 0
export const recordFailure = (key) => {
  const now = Date.now()
  let entry = failedAttempts.get(key)
  if (!entry || entry.until <= now) entry = { count: 0, until: 0 }
  entry.count += 1
  entry.until = now + LOGIN_LOCKOUT_MS
  failedAttempts.set(key, entry)
  // shortcut: expired entries are swept at most once a minute and only past 10,000 keys; raise the cap if many IPs fail at once
  if (failedAttempts.size > 10000 && now - lastSweep > 60 * 1000) {
    lastSweep = now
    for (const [k, v] of failedAttempts) if (v.until <= now) failedAttempts.delete(k)
  }
  return entry.count
}

export const clearFailures = (key) => failedAttempts.delete(key)

// Addresses that have signed in to an account before. They skip the account-wide lock, so strangers
// guessing from elsewhere cannot keep the owner out. The per-address lock still applies to them.
// shortcut: in memory and capped, so a restart forgets them; persist if owners still get locked out
const knownLogins = new Set()
export const isKnownLogin = (key) => knownLogins.has(key)
export const rememberLogin = (key) => {
  knownLogins.add(key)
  if (knownLogins.size > 10000) knownLogins.delete(knownLogins.values().next().value)
}
