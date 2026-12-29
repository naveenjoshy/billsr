// Event type of an audit row, from whole words in its description, which also holds customer names. The first match wins.
// The admin page also filters in the database with these patterns, so both screens read them from here.
// Quoted text is skipped, since that is where customer and scheme names sit.
const outsideQuotes = (words) => new RegExp(`^(?:[^"]|"[^"]*")*?\\b(${words})\\b`, 'i')

export const WARN = outsideQuotes('breach|breached|warn|warned|warning|exceeded|cancellation')
export const DANGER = outsideQuotes('suspend|suspended|suspension|lock|locked|block|blocked|drop|dropped|delete|deleted')
export const SETTLE = outsideQuotes('settle|settled|settlement|deposit|deposited|payout|handover')

export function auditType(description = '') {
  if (WARN.test(description)) return 'warning'
  if (DANGER.test(description)) return 'danger'
  return SETTLE.test(description) ? 'settlement' : 'info'
}
