// Keyboards often swap in curly quotes and long dashes; those become their plain forms. Everything else
// outside an English keyboard (other scripts, emoji) is removed. The server refuses it too.
export const toEnglish = (text) =>
  text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\t\r\n]/g, '')

const TEXT_TYPES = new Set(['text', 'search', 'tel', 'url', 'email'])

function clean(event) {
  const field = event.target
  const isTextArea = field instanceof HTMLTextAreaElement
  if (!isTextArea && !(field instanceof HTMLInputElement && TEXT_TYPES.has(field.type))) return
  // A password shown as text is still a password.
  if (field.autocomplete === 'current-password') return
  const next = toEnglish(field.value)
  if (next === field.value) return
  const caret = field.selectionStart
  const before = caret == null ? null : toEnglish(field.value.slice(0, caret)).length
  // The browser's own setter, so React sees the change and updates its state.
  const prototype = isTextArea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, next)
  if (before != null) field.setSelectionRange(before, before)
}

// One listener for every text box in the app. It runs before React's own handlers.
export const installEnglishOnly = () => document.addEventListener('input', clean, true)
