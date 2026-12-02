import { useCallback } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import {
  getRouteStorageKey,
  readStoredRouteId,
  setSelectedRoute,
} from '../store/agentSlice'

/**
 * Persists the agent's selected collection route in Redux + localStorage
 * (scoped to the signed-in user) so it stays selected across page switches
 * and reloads until the agent chooses another route.
 */
export function usePersistedRouteId(user) {
  const dispatch = useDispatch()
  const storageKey = getRouteStorageKey(user)
  const storedInRedux = useSelector((state) => state.agent.selectedRouteByKey[storageKey])
  const selectedRouteId = storedInRedux !== undefined ? storedInRedux : readStoredRouteId(storageKey)

  const setSelectedRouteId = useCallback(
    (routeId) => {
      dispatch(setSelectedRoute({ storageKey, routeId }))
    },
    [dispatch, storageKey],
  )

  return [selectedRouteId, setSelectedRouteId]
}
