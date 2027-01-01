export const pad2 = (n) => String(n).padStart(2, '0')

// Day as 'YYYY-MM-DD' in India time, the business day the server uses. No argument means now.
export const istDayKey = (value = new Date()) => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date)
}

// The last `days` India days, today included, as 'YYYY-MM-DD' bounds.
export const lastDaysRange = (days, now = new Date()) => ({
  from: istDayKey(new Date(new Date(now).getTime() - (days - 1) * 24 * 60 * 60 * 1000)),
  to: istDayKey(now),
})

// First and last instant of an IST day given as 'YYYY-MM-DD'.
export const istDayStart = (day) => new Date(`${day}T00:00:00+05:30`)
export const istDayEnd = (day) => new Date(`${day}T23:59:59+05:30`)

export function formatDateDDMMYYYY(value, { utc = false } = {}) {
  if (!value) return '—'
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const [y, m, d] = value.trim().split('-')
    return `${d}/${m}/${y}`
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  // Default is the India day; utc: true keeps the UTC day for callers that ask for it.
  const [year, month, day] = utc
    ? [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()]
    : istDayKey(date).split('-').map(Number)
  return `${pad2(day)}/${pad2(month)}/${year}`
}

export function formatDateTimeDDMMYYYY(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const datePart = formatDateDDMMYYYY(date)
  const timePart = date.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })
  return `${datePart}, ${timePart}`
}
