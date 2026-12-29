import axios from 'axios'
import { io } from 'socket.io-client'
import { startIdleWatch } from '../utils/idleWatch'
import { isSessionGone } from '../utils/loginRenewal'

let socket = null
// Fired after the browser reconnects on purpose, so screens can reload what they missed.
export const SOCKET_RESYNC_EVENT = 'billsr:socket-resync'
// Fired after an unused page has been signed out, so the app can show the login screen.
export const IDLE_LOGOUT_EVENT = 'billsr:idle-logout'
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

// The login token lasts 10 minutes, so an open page renews it and reconnects before then.
const LOGIN_RENEW_MS = 5 * 60 * 1000
let renewTimer = null

async function renewLogin() {
  try {
    await axios.post('/api/auth/refresh', {}, { withCredentials: true })
    socket.disconnect()
    socket.once('connect', () => window.dispatchEvent(new Event(SOCKET_RESYNC_EVENT)))
    socket.connect()
  } catch (err) {
    // Only a 401 means the login is gone; other failures try again on the next tick.
    if (isSessionGone(err)) stopRenewing()
  }
}

function stopRenewing() {
  clearInterval(renewTimer)
  renewTimer = null
  stopIdleWatch?.()
  stopIdleWatch = null
}

let stopIdleWatch = null
let signingOut = false

// Renewing alone would keep an untouched page signed in for ever.
async function signOutIdle() {
  if (signingOut) return
  signingOut = true
  try {
    await axios.post('/api/auth/logout', {}, { withCredentials: true })
    window.dispatchEvent(new Event(IDLE_LOGOUT_EVENT))
  } catch {
    // Offline: the saved screens stay usable, and the next check tries again.
  } finally {
    signingOut = false
  }
}

export function connectSocket() {
  const s = getSocket()
  if (!s.connected) {
    s.connect()
  }
  renewTimer ??= setInterval(renewLogin, LOGIN_RENEW_MS)
  stopIdleWatch ??= startIdleWatch(signOutIdle)
  return s
}

export function disconnectSocket() {
  stopRenewing()
  if (!socket) return
  if (socket.connected || socket.active) {
    socket.disconnect()
  }
}
