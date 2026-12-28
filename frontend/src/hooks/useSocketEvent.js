import { useEffect, useRef } from 'react'
import { getSocket } from '../services/socketClient'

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

    const listeners = eventList.map((eventName) => {
      if (eventName === 'reconnect') {
        const fn = () => dispatchEvent(undefined, 'reconnect')
        socket.io.on('reconnect', fn)
        return { target: socket.io, eventName: 'reconnect', fn }
      }
      const fn = (payload) => dispatchEvent(payload, eventName)
      socket.on(eventName, fn)
      return { target: socket, eventName, fn }
    })

    return () => {
      if (timer) window.clearTimeout(timer)
      for (const { target, eventName, fn } of listeners) {
        target.off(eventName, fn)
      }
    }
  }, [eventKey, debounceMs])
}
