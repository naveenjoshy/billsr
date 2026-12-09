import { Server } from 'socket.io'
import { verifyTokenAndSession } from '../middleware/auth.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'

let ioInstance = null
const SESSION_RECHECK_MS = 60 * 1000

function parseCookieHeader(cookieHeader = '') {
  const cookies = {}
  if (!cookieHeader) return cookies
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=')
    if (eqIdx === -1) continue
    const key = part.slice(0, eqIdx).trim()
    const val = part.slice(eqIdx + 1).trim()
    if (!key) continue
    try {
      cookies[key] = decodeURIComponent(val)
    } catch {
      cookies[key] = val
    }
  }
  return cookies
}

/**
 * Initializes Socket.IO on the shared HTTP server with JWT/Session auth and
 * tenant-scoped rooms (`user:<id>`, `bank:<id>`, `agent:<id>`, `role:Superadmin`).
 */
export function initSocket(httpServer) {
  if (ioInstance) return ioInstance

  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CLIENT_URL || 'http://localhost:5173',
      credentials: true,
    },
  })

  io.use(async (socket, next) => {
    try {
      const cookies = parseCookieHeader(socket.handshake.headers?.cookie)
      const bearer = socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '')
      const token = cookies.accessToken || socket.handshake.auth?.token || bearer

      const result = await verifyTokenAndSession(token, { allowPending: false, touchSession: false })
      if (result.errorStatus) {
        return next(new Error(result.errorMessage || 'Unauthorized'))
      }

      socket.data.auth = result.auth
      socket.data.token = token
      await joinRooms(socket)

      // Re-check the session so a logout, password reset or idle timeout ends the socket too.
      const recheck = setInterval(async () => {
        try {
          const check = await verifyTokenAndSession(token, { allowPending: false, touchSession: false })
          if (check.errorStatus) socket.disconnect(true)
        } catch {
          socket.disconnect(true)
        }
      }, SESSION_RECHECK_MS)
      socket.on('disconnect', () => clearInterval(recheck))

      return next()
    } catch {
      return next(new Error('Unauthorized'))
    }
  })

  ioInstance = io
  return io
}

// Joins before the connection opens, so no event emitted during setup is missed.
async function joinRooms(socket) {
  const { sub: userId, role } = socket.data.auth
  socket.join(`user:${String(userId)}`)

  try {
    if (role === 'Bank') {
      const bank = await Bank.findOne({ user_id: userId }).select('_id').lean()
      if (bank?._id) socket.join(`bank:${String(bank._id)}`)
    } else if (role === 'Agent') {
      const agent = await Agent.findOne({ user_id: userId }).select('_id').lean()
      if (agent?._id) socket.join(`agent:${String(agent._id)}`)
    } else if (role === 'Superadmin') {
      socket.join('role:Superadmin')
    }
  } catch (err) {
    console.error('Socket room resolution error:', err)
  }
}

export async function closeSocket() {
  if (!ioInstance) return
  await ioInstance.close()
  ioInstance = null
}

function emitToRoom(room, event, payload) {
  if (!ioInstance || !room) return
  ioInstance.to(room).emit(event, {
    ...payload,
    emittedAt: new Date().toISOString(),
  })
}

export function emitToBank(bankId, event, payload = {}) {
  if (!bankId) return
  emitToRoom(`bank:${String(bankId)}`, event, payload)
}

export function emitToAgent(agentId, event, payload = {}) {
  if (!agentId) return
  emitToRoom(`agent:${String(agentId)}`, event, payload)
}

export function emitToUser(userId, event, payload = {}) {
  if (!userId) return
  emitToRoom(`user:${String(userId)}`, event, payload)
}

export function emitToSuperadmin(event, payload = {}) {
  emitToRoom('role:Superadmin', event, payload)
}
