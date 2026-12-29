// One CSV text cell: quoted, inner quotes doubled, and a leading = + - @ tab or CR is prefixed with ' so a spreadsheet shows it as text, not a formula.
export function csvCell(value) {
  const text = value == null ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}

// Saves CSV lines as a file. A Blob keeps every character, where a data: address stops at the first #.
export function downloadCsv(filename, lines) {
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
