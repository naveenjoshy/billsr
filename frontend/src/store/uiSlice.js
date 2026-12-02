import { createSlice } from '@reduxjs/toolkit'

const THEME_KEY = 'billsr_theme'

function getInitialTheme() {
  try {
    const stored = window.localStorage.getItem(THEME_KEY)
    if (stored === 'light' || stored === 'dark') return stored
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

const uiSlice = createSlice({
  name: 'ui',
  initialState: {
    theme: getInitialTheme(),
    toasts: [],
    bankView: 'dashboard',
    ledgerFilters: null,
  },
  reducers: {
    toggleTheme: (state) => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark'
    },
    setTheme: (state, action) => {
      if (action.payload === 'dark' || action.payload === 'light') {
        state.theme = action.payload
      }
    },
    addToast: (state, action) => {
      const { id, message, type = 'info', title = '', duration = 4000 } = action.payload
      const exists = state.toasts.some(
        (t) => t.message === message && t.type === type && t.title === title,
      )
      if (!exists) {
        state.toasts.push({ id, message, type, title, duration })
      }
    },
    dismissToast: (state, action) => {
      state.toasts = state.toasts.filter((t) => t.id !== action.payload)
    },
    setBankNavigation: (state, action) => {
      state.bankView = action.payload.view
      state.ledgerFilters = action.payload.params ?? null
    },
    resetBankNavigation: (state) => {
      state.bankView = 'dashboard'
      state.ledgerFilters = null
    },
  },
})

export const {
  toggleTheme,
  setTheme,
  addToast,
  dismissToast,
  setBankNavigation,
  resetBankNavigation,
} = uiSlice.actions

export default uiSlice.reducer
