// Event type of an audit row, from whole words in its description, which also holds customer names. The first match wins.
// The admin page also filters in the database with these patterns, so both screens read them from here.
export const WARN = /\b(breach|breached|warn|warned|warning|exceeded|cancellation)\b/i
export const DANGER = /\b(suspend|suspended|suspension|lock|locked|block|blocked|drop|dropped|delete|deleted)\b/i
export const SETTLE = /\b(settle|settled|settlement|deposit|deposited|payout|handover)\b/i

export function auditType(description = '') {
  if (WARN.test(description)) return 'warning'
  if (DANGER.test(description)) return 'danger'
  return SETTLE.test(description) ? 'settlement' : 'info'
}
