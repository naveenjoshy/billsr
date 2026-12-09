export const pad2 = (n) => String(n).padStart(2, '0')

export function formatDateDDMMYYYY(value, { utc = false } = {}) {
  if (!value) return '—'
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const [y, m, d] = value.trim().split('-')
    return `${d}/${m}/${y}`
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const day = String(utc ? date.getUTCDate() : date.getDate()).padStart(2, '0')
  const month = String((utc ? date.getUTCMonth() : date.getMonth()) + 1).padStart(2, '0')
  const year = utc ? date.getUTCFullYear() : date.getFullYear()
  return `${day}/${month}/${year}`
}

export function formatDateTimeDDMMYYYY(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const datePart = formatDateDDMMYYYY(date)
  const timePart = date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })
  return `${datePart}, ${timePart}`
}
