import { useEffect, useRef } from 'react'
import { getSocket } from '../services/socketClient'

/**
 * Subscribes a React component to one or more Socket.IO events without
 * tearing down listeners when the callback identity changes.
 */
export function useSocketEvent(events, handler) {
  const handlerRef = useRef(handler)
  useEffect(() => {
    handlerRef.current = handler
  }, [handler])

  const eventKey = Array.isArray(events) ? events.join('|') : String(events || '')

  useEffect(() => {
    if (!eventKey) return
    const eventList = eventKey.split('|').filter(Boolean)
    const socket = getSocket()

    const listeners = eventList.map((eventName) => {
      const fn = (payload) => {
        handlerRef.current?.(payload, eventName)
      }
      socket.on(eventName, fn)
      return { eventName, fn }
    })

    return () => {
      for (const { eventName, fn } of listeners) {
        socket.off(eventName, fn)
      }
    }
  }, [eventKey])
}
