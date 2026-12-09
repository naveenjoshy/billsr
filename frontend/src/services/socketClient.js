import axios from 'axios'
import { io } from 'socket.io-client'

let socket = null
let refreshingSocketAuth = false

export function getSocket() {
  if (!socket) {
    socket = io({
      withCredentials: true,
      autoConnect: false,
      transports: ['websocket', 'polling'],
    })

    socket.on('connect_error', async (err) => {
      if (refreshingSocketAuth) return
      const msg = String(err?.message || '').toLowerCase()
      if (!msg.includes('unauthorized') && !msg.includes('auth')) return

      refreshingSocketAuth = true
      try {
        await axios.post('/api/auth/refresh', {}, { withCredentials: true })
        if (socket && !socket.connected) {
          socket.connect()
        }
      } catch {
        // Session cannot be refreshed; REST requests will handle logout redirect.
      } finally {
        refreshingSocketAuth = false
      }
    })
  }
  return socket
}

export function connectSocket() {
  const s = getSocket()
  if (!s.connected) {
    s.connect()
  }
  return s
}

export function disconnectSocket() {
  if (!socket) return
  if (socket.connected || socket.active) {
    socket.disconnect()
  }
}
