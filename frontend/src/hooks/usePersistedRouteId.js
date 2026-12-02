import { useCallback, useState } from 'react'

const STORAGE_PREFIX = 'billsr:selectedRoute:'

function getStorageKey(user) {
  const identity = user?._id || user?.id || user?.userID || 'default'
  return `${STORAGE_PREFIX}${identity}`
}

function readStoredRouteId(key) {
  try {
    return window.localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

/**
 * Persists the agent's selected collection route in localStorage (scoped to the
 * signed-in user) so it stays selected across page switches and reloads until
 * the agent chooses another route.
 */
export function usePersistedRouteId(user) {
  const storageKey = getStorageKey(user)
  const [selection, setSelection] = useState(() => ({
    key: storageKey,
    value: readStoredRouteId(storageKey),
  }))

  const selectedRouteId =
    selection.key === storageKey ? selection.value : readStoredRouteId(storageKey)

  const setSelectedRouteId = useCallback(
    (routeId) => {
      const next = routeId || ''
      setSelection({ key: storageKey, value: next })
      try {
        if (next) window.localStorage.setItem(storageKey, next)
        else window.localStorage.removeItem(storageKey)
      } catch {
        // Ignore storage quota / private-mode errors
      }
    },
    [storageKey],
  )

  return [selectedRouteId, setSelectedRouteId]
}
