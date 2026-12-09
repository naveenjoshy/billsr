// One CSV text cell: quoted, inner quotes doubled, and a leading = + - @ tab or CR is prefixed with ' so a spreadsheet shows it as text, not a formula.
export function csvCell(value) {
  const text = value == null ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}
