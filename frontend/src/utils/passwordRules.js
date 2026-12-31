export const PASSWORD_RULES = [
  { label: 'At least 8 characters', test: (value) => value.length >= 8 },
  { label: 'A capital letter', test: (value) => /[A-Z]/.test(value) },
  { label: 'A small letter', test: (value) => /[a-z]/.test(value) },
  { label: 'A number', test: (value) => /[0-9]/.test(value) },
  { label: 'A symbol', test: (value) => /[^A-Za-z0-9\s]/.test(value) },
]

export const isStrongPassword = (value) =>
  PASSWORD_RULES.every((rule) => rule.test(value)) && !/\s/.test(value)

// The new-password buttons stay off until this is true.
export const isNewPasswordReady = (password, confirm) => isStrongPassword(password) && password === confirm
