// Business days are India Standard Time (UTC+05:30, no daylight saving), whatever the server clock says.
const OFFSET = '+05:30'

// Day key 'YYYY-MM-DD' for an instant, as seen in India.
export const istDayKey = (value) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(value))

// First and last instant of an IST day given as 'YYYY-MM-DD'.
export const istDayStart = (day) => new Date(`${day}T00:00:00.000${OFFSET}`)
export const istDayEnd = (day) => new Date(`${day}T23:59:59.999${OFFSET}`)

// First and last instant of the IST day that contains an instant.
export const istDayBounds = (value) => {
  const day = istDayKey(value)
  return { start: istDayStart(day), end: istDayEnd(day) }
}

// First and last instant of the IST month given as 'YYYY-MM'.
export const istMonthBounds = (month) => {
  const [year, monthNo] = month.split('-').map(Number)
  const lastDay = String(new Date(Date.UTC(year, monthNo, 0)).getUTCDate()).padStart(2, '0')
  return { start: istDayStart(`${month}-01`), end: istDayEnd(`${month}-${lastDay}`) }
}

// Start of the Monday (IST) of the week that contains an instant.
export const istWeekStart = (value) => {
  const key = istDayKey(value)
  const dayOfWeek = new Date(`${key}T00:00:00Z`).getUTCDay()
  const monday = new Date(Date.parse(`${key}T00:00:00Z`) - ((dayOfWeek + 6) % 7) * 24 * 60 * 60 * 1000)
  return istDayStart(monday.toISOString().slice(0, 10))
}

// Day label 'DD/MM/YYYY' in India.
export const istDayLabel = (value) => {
  const [year, month, day] = istDayKey(value).split('-')
  return `${day}/${month}/${year}`
}

// Month title such as 'December 2026' in India.
export const istMonthLabel = (value) => new Date(value).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'long', year: 'numeric' })

// Start, end and label of a report period in India time: today, week, month, year, or custom (from..to).
// Unknown or missing dates in a custom range fall back to today.
export const istReportRange = (range, from, to, now = new Date()) => {
  const todayKey = istDayKey(now)
  const year = todayKey.slice(0, 4)
  const validDay = (value) => (value && !Number.isNaN(new Date(value).getTime()) ? value : now)
  if (range === 'week') {
    const start = istWeekStart(now)
    const end = istDayBounds(now).end
    return { start, end, rangeLabel: `This Week (${istDayLabel(start)} - ${istDayLabel(end)})` }
  }
  if (range === 'month') {
    const { start, end } = istMonthBounds(todayKey.slice(0, 7))
    return { start, end, rangeLabel: `This Month (${istMonthLabel(start)})` }
  }
  if (range === 'year') {
    return { start: istDayStart(`${year}-01-01`), end: istDayEnd(`${year}-12-31`), rangeLabel: `This Year (${year})` }
  }
  if (range === 'financialYear') {
    const first = Number(todayKey.slice(5, 7)) >= 4 ? Number(year) : Number(year) - 1
    return { start: istDayStart(`${first}-04-01`), end: istDayEnd(`${first + 1}-03-31`), rangeLabel: `Financial Year ${first}-${String(first + 1).slice(2)}` }
  }
  if (range === 'custom') {
    const start = istDayBounds(validDay(from)).start
    // Longer than a year would load too many rows into one request, so the range stops one year after its start.
    const cap = new Date(start.getTime() + 366 * 24 * 60 * 60 * 1000 - 1)
    const end = new Date(Math.min(istDayBounds(validDay(to)).end.getTime(), cap.getTime()))
    return { start, end, rangeLabel: `Custom (${istDayLabel(start)} to ${istDayLabel(end)})` }
  }
  const { start, end } = istDayBounds(now)
  return { start, end, rangeLabel: `Today (${istDayLabel(start)})` }
}

// Clock time 'HH:MM:SS' in India.
export const istTimeLabel = (value) => new Date(value).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' })
