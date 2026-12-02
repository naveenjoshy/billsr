import { createSlice } from '@reduxjs/toolkit'

const STORAGE_PREFIX = 'billsr:selectedRoute:'

export function getRouteStorageKey(user) {
  const identity = user?._id || user?.id || user?.userID || 'default'
  return `${STORAGE_PREFIX}${identity}`
}

export function readStoredRouteId(storageKey) {
  try {
    return window.localStorage.getItem(storageKey) || ''
  } catch {
    return ''
  }
}

const agentSlice = createSlice({
  name: 'agent',
  initialState: {
    selectedRouteByKey: {},
  },
  reducers: {
    setSelectedRoute: (state, action) => {
      const { storageKey, routeId } = action.payload
      const next = routeId || ''
      state.selectedRouteByKey[storageKey] = next
      try {
        if (next) window.localStorage.setItem(storageKey, next)
        else window.localStorage.removeItem(storageKey)
      } catch {
        // Ignore storage quota / private-mode errors
      }
    },
  },
})

export const { setSelectedRoute } = agentSlice.actions
export default agentSlice.reducer
