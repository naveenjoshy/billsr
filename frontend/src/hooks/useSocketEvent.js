import { useEffect, useRef } from 'react'
import { SOCKET_RESYNC_EVENT, getSocket } from '../services/socketClient'

// Receipt status changes: anything that shows totals, balances or cash must reload on these.
export const TRANSACTION_CHANGE_EVENTS = ['transaction:status_updated', 'transaction:cancellation_updated']

/**
 * Subscribes a React component to one or more Socket.IO events without
 * tearing down listeners when the callback identity changes.
 * Use `'reconnect'` to run only after a dropped connection recovers (avoiding initial mount double-fetch).
 */
export function useSocketEvent(events, handler, { debounceMs = 0 } = {}) {
  const handlerRef = useRef(handler)
  useEffect(() => {
    handlerRef.current = handler
  }, [handler])

  const eventKey = Array.isArray(events) ? events.join('|') : String(events || '')

  useEffect(() => {
    if (!eventKey) return
    const eventList = eventKey.split('|').filter(Boolean)
    const socket = getSocket()
    let timer = null

    const dispatchEvent = (payload, eventName) => {
      if (debounceMs > 0) {
        if (timer) window.clearTimeout(timer)
        timer = window.setTimeout(() => {
          timer = null
          handlerRef.current?.(payload, eventName)
        }, debounceMs)
      } else {
        handlerRef.current?.(payload, eventName)
      }
    }

    // 'reconnect' also fires after the login refresh reconnects on purpose, which socket.io does not report itself.
    const offs = eventList.map((eventName) => {
      if (eventName === 'reconnect') {
        const fn = () => dispatchEvent(undefined, 'reconnect')
        socket.io.on('reconnect', fn)
        window.addEventListener(SOCKET_RESYNC_EVENT, fn)
        return () => {
          socket.io.off('reconnect', fn)
          window.removeEventListener(SOCKET_RESYNC_EVENT, fn)
        }
      }
      const fn = (payload) => dispatchEvent(payload, eventName)
      socket.on(eventName, fn)
      return () => socket.off(eventName, fn)
    })

    return () => {
      if (timer) window.clearTimeout(timer)
      for (const off of offs) off()
    }
  }, [eventKey, debounceMs])
}
